"""Tillägg som resesöket använder: aviseringar för fästa resor (Web Push),
delad resa med position och väder från SMHI. Allt hålls i minnet: klienten registrerar om sig.

Web Push kräver paketet cryptography (finns i Docker-bilden). Saknas det svarar /api/push/nyckel 503
och resten fungerar ändå. VAPID-nyckeln läses från miljövariabeln VAPID (privat nyckel, PEM eller
base64url av 32 byte). Saknas den skapas en ny vid start; klienterna prenumererar då om automatiskt.
"""
import base64
import json
import math
import os
import re as _re
import secrets
import smtplib
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from email.message import EmailMessage
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Stockholm")   # Fly kör i UTC

try:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
except ImportError:  # pragma: no cover
    ec = None


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# ---------------- Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID) ----------------

def _vapid_key():
    if ec is None:
        return None
    raw = os.environ.get("VAPID", "").strip()
    if raw.startswith("-----"):
        return serialization.load_pem_private_key(raw.encode(), None)
    if raw:
        return ec.derive_private_key(int.from_bytes(unb64u(raw), "big"), ec.SECP256R1())
    print("VAPID saknas: skapar en tillfällig nyckel (prenumerationer gäller tills appen startas om)", flush=True)
    return ec.generate_private_key(ec.SECP256R1())


VAPID = _vapid_key()


def _pub(key):
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def vapid_public():
    return b64u(_pub(VAPID)) if VAPID else None


def _hkdf(salt, ikm, info, n):
    return HKDF(algorithm=hashes.SHA256(), length=n, salt=salt, info=info).derive(ikm)


def _encrypt(sub, payload):
    ua_pub = unb64u(sub["keys"]["p256dh"])
    auth = unb64u(sub["keys"]["auth"])
    as_key = ec.generate_private_key(ec.SECP256R1())
    as_pub = _pub(as_key)
    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub)
    shared = as_key.exchange(ec.ECDH(), ua_key)
    ikm = _hkdf(auth, shared, b"WebPush: info\x00" + ua_pub + as_pub, 32)
    salt = secrets.token_bytes(16)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    body = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    return salt + (4096).to_bytes(4, "big") + bytes([len(as_pub)]) + as_pub + body


def _jwt(aud):
    head = b64u(json.dumps({"typ": "JWT", "alg": "ES256"}).encode())
    claims = b64u(json.dumps({"aud": aud, "exp": int(time.time()) + 12 * 3600,
                              "sub": "https://resesok.fly.dev"}).encode())
    msg = f"{head}.{claims}".encode()
    r, s = decode_dss_signature(VAPID.sign(msg, ec.ECDSA(hashes.SHA256())))
    return f"{head}.{claims}.{b64u(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


def skicka(sub, data, ttl=600):
    """Skicka en avisering. Returnerar HTTP-status (404/410 = prenumerationen finns inte längre)."""
    u = urllib.parse.urlparse(sub["endpoint"])
    body = _encrypt(sub, json.dumps(data, ensure_ascii=False).encode())
    req = urllib.request.Request(sub["endpoint"], data=body, method="POST", headers={
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": str(ttl),
        "Urgency": "high", "Authorization": f"vapid t={_jwt(f'{u.scheme}://{u.netloc}')}, k={vapid_public()}"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status
    except urllib.error.HTTPError as e:
        print(f"Push {e.code}: {e.read()[:200]!r}", flush=True)
        return e.code
    except Exception as e:  # noqa: BLE001
        print(f"Push misslyckades: {e}", flush=True)
        return 0


# ---------------- Bevakning av fästa resor ----------------
# Klienten skickar resans ben (id, tider, pattern, hållplatsindex). Varje halvminut läses realtid och
# fordonspositioner ur OTP, och en avisering skickas en gång per händelse.

_bevak = {}          # "endpoint|resans id" -> {"sub", "resa", "skickat": set, "slut"}
_lock = threading.Lock()
_stops = {}          # pattern-kod -> [(lat, lon)]
OTP = {"url": ""}
NAVET = os.environ.get("NAVET", "https://navet-api.fly.dev").rstrip("/")

# Händelsetyper som användaren väljer bland. Nyckelns prefix avgör typen.
TYPER = ("ga", "andring", "byte", "storning")
STANDARD_TYPER = ("ga", "andring", "byte")
_TYP = {"ga": "ga", "nara": "ga", "inst": "andring", "sen": "andring", "byte": "andring", "av": "byte", "stor": "storning"}


def typ(nyckel):
    return _TYP.get(_re.match(r"[a-z]+", nyckel).group(0), "andring")


def _otp(query):
    req = urllib.request.Request(OTP["url"] + "/otp/gtfs/v1", data=json.dumps({"query": query}).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read()).get("data") or {}


def _q(s):
    return json.dumps(str(s))


def _dist(a, b):
    dy = (a[0] - b[0]) * 111320
    dx = (a[1] - b[1]) * 111320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def _pos_on(stops, p):
    """Var på linjen fordonet är, som ett hållplatsindex med decimaler (3.4 = mellan hållplats 3 och 4)."""
    best, bi = None, 0.0
    for k in range(len(stops) - 1):
        a, b = stops[k], stops[k + 1]
        L = _dist(a, b) or 1
        da, db = _dist(a, p), _dist(b, p)
        t = max(0.0, min(1.0, (da * da - db * db + L * L) / (2 * L * L)))
        q = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
        d = _dist(q, p)
        if best is None or d < best:
            best, bi = d, k + t
    return bi if best is not None and best < 600 else None


def _hhmm(ms):
    return datetime.fromtimestamp(ms / 1000, TZ).strftime("%H:%M")


def _namn(leg):
    return f"{leg.get('slag', '')} {leg.get('linje', '')}".strip()


def _handelser(resa, rt, fordon, now):
    """Vilka aviseringar som gäller just nu, som (nyckel, rubrik, text)."""
    ut = []
    legs = resa["legs"]
    transit = [i for i, l in enumerate(legs) if l.get("transit")]
    for i in transit:
        l, r = legs[i], rt.get(i) or {}
        s = r.get("start") or l["start"]
        e = r.get("end") or l["end"]
        if r.get("state") == "CANCELED":
            ut.append((f"inst{i}", f"{_namn(l)} är inställd", f"Avgången {_hhmm(l['start'])} från {l['from']} är inställd. Öppna resan för att hitta en ny."))
        delay = (s - l["start"]) / 60000
        if delay >= 5:
            ut.append((f"sen{i}-{int(delay // 5)}", f"{_namn(l)} är {round(delay)} min sen",
                       f"Avgår {_hhmm(s)} i stället för {_hhmm(l['start'])} från {l['from']}."))
        # Byte som inte hinns
        prev = next((j for j in reversed(transit) if j < i), None)
        if prev is not None:
            pe = (rt.get(prev) or {}).get("end") or legs[prev]["end"]
            gang = sum(legs[k].get("sek", 0) for k in range(prev + 1, i)) * 1000
            if s - pe - gang < 0 and now < s:
                ut.append((f"byte{i}", "Bytet hinns troligen inte",
                           f"{_namn(legs[prev])} kommer fram {_hhmm(pe)}, {_namn(l)} går {_hhmm(s)}. Öppna resan för att hitta en ny."))
        pos = fordon.get(i)
        b, a = l.get("bi"), l.get("ai")
        if pos is not None and b is not None and now < s + 60000:
            kvar = b - pos
            if 0 < kvar <= 2.2:
                n = math.ceil(kvar)
                ut.append((f"nara{i}", f"{_namn(l)} är {'en hållplats' if n == 1 else f'{n} hållplatser'} bort",
                           f"Mot {l.get('mot', '')}, beräknas avgå {_hhmm(s)} från {l['from']}."))
        nasta = False
        if pos is not None and a is not None and b is not None and pos > b + 0.5:
            nasta = a - 1 <= pos < a
        elif e - 100000 <= now < e:
            nasta = True
        if nasta and a != b:
            ut.append((f"av{i}", f"Kliv av vid nästa: {l['to']}", f"{_namn(l)} är framme {_hhmm(e)}."
                       + (f" Byt till {_namn(legs[nxt])} {_hhmm(legs[nxt]['start'])}." if (nxt := next((j for j in transit if j > i), None)) is not None else "")))
    if transit:
        f = legs[transit[0]]
        s = (rt.get(transit[0]) or {}).get("start") or f["start"]
        gang = sum(legs[k].get("sek", 0) for k in range(transit[0])) * 1000
        ga = s - gang
        if ga - 180000 <= now < ga + 60000:
            ut.append(("ga", "Dags att gå",
                       f"{_namn(f)} avgår {_hhmm(s)} från {f['from']}" + (f", {round(gang / 60000)} min promenad." if gang else ".")))
    return ut


# ---- Störningar på resans linjer och sträckor (SL:s meddelanden via navet) ----
_alerts = {"t": 0, "d": []}
# Hållplatsändringar räknas bara där man kliver på eller av (samma regel som navets linjebevakningar)
HPL_ANDRING = _re.compile(r"hållplats\S*\s.*\b(flyttad|indragen|avstängd|inställd)|indrag(en|na) hållplats", _re.I)
# OTP:s trafikslag → navets (lokalbanor kan vara tram eller train hos SL)
SLAG = {"SUBWAY": {"metro"}, "RAIL": {"train"}, "MONORAIL": {"train"}, "TRAM": {"tram", "train"}, "BUS": {"bus"},
        "COACH": {"bus"}, "TROLLEYBUS": {"bus"}, "FERRY": {"ferry"}}


def _norm_hpl(s):
    s = _re.sub(r"\s+(station|stn)$", "", str(s or "").lower())
    return _re.sub(r"[^a-zåäöéü0-9]+", " ", s).strip()


def _hamta_alerts(now):
    if now - _alerts["t"] > 60000:
        try:
            with urllib.request.urlopen(NAVET + "/v1/alerts?kategori=trafik", timeout=30) as r:
                d = json.loads(r.read())
            _alerts["d"] = (d.get("storningar") or []) if d.get("tillganglig", True) else []
            _alerts["t"] = now
        except Exception as e:  # noqa: BLE001
            print(f"Störningar: {e}", flush=True)
    return _alerts["d"]


def _storningar(resa, alerts, now):
    """Trafikhindrande störningar på resans ben, som (nyckel, rubrik, text)."""
    ut = []
    for i, l in enumerate(resa["legs"]):
        if not l.get("transit") or now > l["end"]:
            continue
        slag, nr = SLAG.get(l.get("mode"), set()), str(l.get("linje", ""))
        hpl = [_norm_hpl(h) for h in (l.get("hpl") or [l.get("from"), l.get("to")])]
        for a in alerts:
            if a.get("kategori") != "trafik" or a.get("enskild_avgang"):
                continue
            if not any(str(x.get("nummer")) == nr and x.get("trafikslag") in slag for x in a.get("linjer") or []):
                continue
            if (a.get("fran") or 0) * 1000 > l["end"] or (a.get("till") and a["till"] * 1000 < l["start"]):
                continue
            andring = bool(HPL_ANDRING.search(a.get("rubrik") or ""))
            delar = [hpl[0], hpl[-1]] if andring else hpl
            omr = [_norm_hpl(o.get("namn")) for o in a.get("stopomraden") or []]
            if (any(o in delar for o in omr) if omr else not andring):
                ut.append((f"stor{i}-{a.get('id')}", f"{_namn(l)}: {a.get('rubrik') or 'störning'}", a.get("text") or ""))
    return ut


def _kontrollera(w, now):
    resa = w["resa"]
    legs = resa["legs"]
    aktiva = [i for i, l in enumerate(legs) if l.get("transit") and l.get("id")
              and l["start"] - 3 * 3600000 < now < l["end"] + 600000]
    if not aktiva:
        return []
    parts = []
    for i in aktiva:
        l = legs[i]
        parts.append(f"l{i}: leg(id:{_q(l['id'])}){{ realtimeState start{{ scheduledTime estimated{{ time }} }} end{{ scheduledTime estimated{{ time }} }} }}")
        if l.get("pattern") and l["start"] - 1800000 < now:
            need = "" if l["pattern"] in _stops else "stops{ lat lon }"
            parts.append(f"p{i}: pattern(id:{_q(l['pattern'])}){{ {need} vehiclePositions{{ lat lon lastUpdate trip{{ gtfsId }} }} }}")
    d = _otp("{ " + " ".join(parts) + " }")

    def ms(t):
        try:
            return int(datetime.fromisoformat(t).timestamp() * 1000) if t else None
        except ValueError:
            return None

    rt, fordon = {}, {}
    for i in aktiva:
        x = d.get(f"l{i}") or {}
        rt[i] = {"state": x.get("realtimeState"),
                 "start": ms(((x.get("start") or {}).get("estimated") or {}).get("time") or (x.get("start") or {}).get("scheduledTime")),
                 "end": ms(((x.get("end") or {}).get("estimated") or {}).get("time") or (x.get("end") or {}).get("scheduledTime"))}
        p = d.get(f"p{i}")
        if p:
            if p.get("stops"):
                _stops[legs[i]["pattern"]] = [(s["lat"], s["lon"]) for s in p["stops"]]
            st = _stops.get(legs[i]["pattern"])
            v = [v for v in p.get("vehiclePositions") or [] if (v.get("trip") or {}).get("gtfsId") == legs[i].get("trip")
                 and (v.get("lastUpdate") or 0) > now / 1000 - 300]
            if st and v:
                v = max(v, key=lambda v: v.get("lastUpdate") or 0)
                fordon[i] = _pos_on(st, (v["lat"], v["lon"]))
    ut = _handelser(resa, rt, {k: v for k, v in fordon.items() if v is not None}, now)
    if "storning" in w["typer"]:
        ut += _storningar(resa, _hamta_alerts(now), now)
    return [h for h in ut if typ(h[0]) in w["typer"]]


def _vakt(hall_vaken):
    while True:
        time.sleep(30)
        with _lock:
            lista = list(_bevak.items())
        if not lista:
            continue
        hall_vaken()
        now = time.time() * 1000
        for ep, w in lista:
            if now > w["slut"]:
                with _lock:
                    _bevak.pop(ep, None)
                continue
            try:
                for key, rubrik, text in _kontrollera(w, now):
                    if key in w["skickat"]:
                        continue
                    w["skickat"].add(key)
                    st = skicka_till(w["sub"], {"title": rubrik, "body": text, "tag": f"{w['resa'].get('id', '')}-{key}",
                                           "url": w["resa"].get("url", ""), "prio": 4 if typ(key) in ("andring", "storning") else 3})
                    if st in (404, 410):        # prenumerationen finns inte längre: ta bort alla dess resor
                        with _lock:
                            for k in [k for k in _bevak if k.startswith(_adress(w["sub"]) + "|")]:
                                _bevak.pop(k, None)
                        break
            except Exception as e:  # noqa: BLE001
                print(f"Bevakning: {e}", flush=True)


def _adress(sub):
    """Kanalens adress: push-endpoint, mailto:adress eller ntfy-server/ämne."""
    if sub.get("ntfy"):
        return f"ntfy:{_ntfy_server(sub)}/{sub['ntfy'].get('amne', '')}"
    return f"mailto:{sub['epost'].lower()}" if sub.get("epost") else sub.get("endpoint", "")


def _nyckel(sub, resa_id):
    return f"{_adress(sub)}|{resa_id or ''}"


def _giltig(sub):
    if sub.get("ntfy"):
        return bool(NTFY_SERVER_RE.match(_ntfy_server(sub)) and NTFY_AMNE_RE.match(sub["ntfy"].get("amne") or ""))
    if sub.get("epost"):
        return bool(EPOST_RE.match(sub["epost"])) and epost_finns()
    return bool(sub.get("endpoint") and (sub.get("keys") or {}).get("p256dh") and VAPID)


def skicka_till(sub, data):
    if sub.get("ntfy"):
        return skicka_ntfy(sub, data)
    if sub.get("epost"):
        return skicka_epost(sub["epost"], data)
    return skicka(sub, data)


def bevaka(body):
    sub, resa = body.get("sub") or {}, body.get("resa") or {}
    if not _giltig(sub) or not resa.get("legs"):
        return 400, {"fel": "Ogiltig e-postadress, eller aviseringar finns inte på servern" if sub.get("epost") else "sub och resa krävs"}
    try:
        slut = max(int(l["end"]) for l in resa["legs"]) + 15 * 60000
    except (KeyError, TypeError, ValueError):
        return 400, {"fel": "resans ben saknar tider"}
    typer = {t for t in (resa.get("typer") or STANDARD_TYPER) if t in TYPER}
    if not typer:
        return 400, {"fel": "välj minst en sorts avisering"}
    k = _nyckel(sub, resa.get("id"))
    with _lock:
        gammal = _bevak.get(k)
        if len(_bevak) > 500 and not gammal:
            return 503, {"fel": "för många bevakningar"}
        _bevak[k] = {"sub": sub, "resa": resa, "typer": typer, "skickat": gammal["skickat"] if gammal else set(), "slut": slut}
    return 200, {"ok": True, "till": slut}


def avbevaka(body):
    with _lock:
        _bevak.pop(_nyckel(body.get("sub") or {}, body.get("id")), None)
    return 200, {"ok": True}


def testa(body):
    sub = body.get("sub") or {}
    if not _giltig(sub):
        return 400, {"fel": "ogiltig mottagare"}
    st = skicka_till(sub, {"title": "Aviseringar är på", "body": "Här kommer besked om resan du har valt att bevaka.", "tag": "test"})
    return (200 if 200 <= st < 300 else 502), {"status": st}


# ---------------- ntfy ----------------
# Mottagaren väljer server (https) och ämne. Ämnet fungerar som ett lösenord: den som vet det kan läsa beskeden.
NTFY_SERVER_RE = _re.compile(r"^https://[\w.-]+(:\d+)?(/[\w.-]+)*$")
NTFY_AMNE_RE = _re.compile(r"^[\w-]{6,64}$")


def _ntfy_server(sub):
    return str(sub["ntfy"].get("server") or "https://ntfy.sh").rstrip("/")


def skicka_ntfy(sub, data):
    url = data.get("url") or ""
    body = {"topic": sub["ntfy"]["amne"], "title": data.get("title", ""), "message": data.get("body") or data.get("title", ""),
            "priority": data.get("prio", 3), "tags": ["warning"] if data.get("prio", 3) >= 4 else ["bus"]}
    if url.startswith("https://"):
        body["click"] = url
    req = urllib.request.Request(_ntfy_server(sub), data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return 502 if e.code in (404, 410) else e.code   # 404/410 betyder här inte att mottagaren är borta
    except Exception as e:  # noqa: BLE001
        print(f"ntfy: {e}", flush=True)
        return 502


# ---------------- E-post (SMTP) ----------------
# SMTP_URL: smtps://användare:lösenord@värd:465 eller smtp://…:587 (STARTTLS). MAIL_FROM: avsändare (annars användaren).
# Adresserna finns bara i minnet så länge resan bevakas och skrivs aldrig till loggen.
EPOST_RE = _re.compile(r"^[^@\s<>,;]{1,64}@[^@\s<>,;]{1,190}\.[a-z]{2,}$", _re.I)
SMTP_URL = os.environ.get("SMTP_URL", "").strip()
MAIL_FROM = os.environ.get("MAIL_FROM", "").strip()
_mail_dag = {}


def epost_finns():
    return bool(SMTP_URL)


def skicka_epost(adress, data):
    dag = time.strftime("%Y-%m-%d")
    k = (adress.lower(), dag)
    if _mail_dag.get(k, 0) >= 40:          # skydd mot att någon använder tjänsten för att skicka mycket post
        return 429
    u = urllib.parse.urlparse(SMTP_URL)
    msg = EmailMessage()
    msg["Subject"] = data.get("title", "Resesök")
    msg["From"] = MAIL_FROM or urllib.parse.unquote(u.username or "")
    msg["To"] = adress
    text = data.get("body", "")
    if data.get("url"):
        text += f"\n\nÖppna resan: {data['url']}"
    msg.set_content(text + "\n\n– Resesök (test). Du får det här för att du slog på aviseringar för en resa.")
    try:
        port = u.port or (465 if u.scheme == "smtps" else 587)
        cls = smtplib.SMTP_SSL if u.scheme == "smtps" else smtplib.SMTP
        with cls(u.hostname, port, timeout=20) as s:
            if u.scheme != "smtps" and u.hostname not in ("localhost", "127.0.0.1"):   # lokalt test utan TLS
                s.starttls()
            if u.username:
                s.login(urllib.parse.unquote(u.username), urllib.parse.unquote(u.password or ""))
            s.send_message(msg)
        _mail_dag[k] = _mail_dag.get(k, 0) + 1
        return 202
    except Exception as e:  # noqa: BLE001
        print(f"E-post misslyckades: {type(e).__name__}", flush=True)
        return 0


# ---------------- Dela resa ----------------

_dela = {}


def dela_skapa(body):
    resa = body.get("resa")
    if not resa or len(json.dumps(resa)) > 200_000:
        return 400, {"fel": "resa saknas eller är för stor"}
    now = time.time() * 1000
    with _lock:
        for k in [k for k, v in _dela.items() if v["slut"] < now]:
            del _dela[k]
        if len(_dela) > 1000:
            return 503, {"fel": "för många delade resor"}
        rid, nyckel = secrets.token_urlsafe(8), secrets.token_urlsafe(16)
        slut = int(max(int(body.get("slut") or 0), now)) + 30 * 60000
        _dela[rid] = {"resa": resa, "nyckel": nyckel, "slut": slut, "pos": None, "at": None, "namn": str(body.get("namn") or "")[:40]}
    return 200, {"id": rid, "nyckel": nyckel, "slut": slut}


def dela_uppdatera(rid, body):
    d = _dela.get(rid)
    if not d or d["slut"] < time.time() * 1000:
        return 404, {"fel": "finns inte"}
    if body.get("nyckel") != d["nyckel"]:
        return 403, {"fel": "fel nyckel"}
    if body.get("sluta"):
        _dela.pop(rid, None)
        return 200, {"ok": True}
    p = body.get("pos")
    if p and isinstance(p.get("lat"), (int, float)) and isinstance(p.get("lon"), (int, float)):
        d["pos"] = {"lat": round(p["lat"], 5), "lon": round(p["lon"], 5), "acc": round(p.get("acc") or 0)}
        d["at"] = int(time.time() * 1000)
    if isinstance(body.get("resa"), dict) and len(json.dumps(body["resa"])) <= 200_000:
        d["resa"] = body["resa"]
    return 200, {"ok": True}


def dela_hamta(rid):
    d = _dela.get(rid)
    if not d or d["slut"] < time.time() * 1000:
        return 404, {"fel": "Resan delas inte längre"}
    return 200, {k: d[k] for k in ("resa", "pos", "at", "slut", "namn")}


# ---------------- Väder (SMHI) ----------------

SMHI = "https://opendata-download-metfcst.smhi.se/api/category/snow1g/version/1/geotype/point/lon/{lon}/lat/{lat}/data.json"
SYMBOL = {1: "Klart", 2: "Nästan klart", 3: "Växlande molnighet", 4: "Halvklart", 5: "Molnigt", 6: "Mulet", 7: "Dimma",
          8: "Lätta regnskurar", 9: "Regnskurar", 10: "Kraftiga regnskurar", 11: "Åska", 12: "Lätta byar av snöblandat regn",
          13: "Byar av snöblandat regn", 14: "Kraftiga byar av snöblandat regn", 15: "Lätta snöbyar", 16: "Snöbyar",
          17: "Kraftiga snöbyar", 18: "Lätt regn", 19: "Regn", 20: "Kraftigt regn", 21: "Åska", 22: "Lätt snöblandat regn",
          23: "Snöblandat regn", 24: "Kraftigt snöblandat regn", 25: "Lätt snöfall", 26: "Snöfall", 27: "Kraftigt snöfall"}
_vader = {}


def vader(qs):
    try:
        lat, lon = round(float(qs["lat"][0]), 2), round(float(qs["lon"][0]), 2)
    except (KeyError, ValueError):
        return 400, {"fel": "lat och lon krävs"}
    if not (55 < lat < 70 and 10 < lon < 25):
        return 400, {"fel": "utanför Sverige"}
    key, now = (lat, lon), time.time()
    hit = _vader.get(key)
    if hit and now - hit[0] < 1800:
        return 200, hit[1]
    try:
        with urllib.request.urlopen(SMHI.format(lat=lat, lon=lon), timeout=10) as r:
            ts = json.loads(r.read())["timeSeries"]
    except Exception as e:  # noqa: BLE001
        return 502, {"fel": f"SMHI svarar inte ({e})"}
    timmar = []
    for t in ts[:13]:
        d = t["data"]
        sym = int(d.get("symbol_code") or 0)
        timmar.append({"tid": t["time"], "temp": d.get("air_temperature"), "vind": d.get("wind_speed"),
                       "mm": d.get("precipitation_amount_median") or 0, "risk": d.get("probability_of_precipitation"),
                       "symbol": sym, "text": SYMBOL.get(sym, "")})
    data = {"timmar": timmar, "källa": "SMHI"}
    if len(_vader) > 300:
        _vader.clear()
    _vader[key] = (now, data)
    return 200, data


def starta(otp_url, hall_vaken):
    OTP["url"] = otp_url
    threading.Thread(target=_vakt, args=(hall_vaken,), daemon=True).start()
