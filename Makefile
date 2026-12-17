# OpenTripPlanner för SL-trafiken
# Samma flöde lokalt (Mac), i GitHub Actions och för deploy till NAS/Fly.

-include .env
export

OTP_VERSION ?= 2.10.0
OTP_IMAGE   ?= docker.io/opentripplanner/opentripplanner:$(OTP_VERSION)
IMAGE       ?= otp-sthlm:local
GHCR_IMAGE  ?= ghcr.io/bangzulu/otp:latest
BUILD_HEAP  ?= 8g
SERVE_HEAP  ?= 5g
PORT        ?= 8080
WEB_PORT    ?= 8000
RT          ?= 1

WORK := $(CURDIR)/work
VENV := $(CURDIR)/.venv

.PHONY: all data graph check-graph router serve web smoke image run-image pull run-ghcr clean print-%

all: data graph

## Egen Python-miljö med pyosmium (för scripts/fix_osm.py), skapas första gången
$(VENV)/bin/python:
	python3 -m venv $(VENV)
	$(VENV)/bin/pip install -q --upgrade pip osmium

## Hämta SL-GTFS + klipp ut och rätta OSM för Stockholms län till work/
data: $(VENV)/bin/python
	PYTHON=$(VENV)/bin/python scripts/fetch-data.sh

## Bygg graph.obj i work/
graph:
	cp config/build-config.json $(WORK)/
	# Bygget behöver ingen realtid; realtidskonfigen kräver TRAFIKLAB_RT_KEY och stoppar annars bygget
	cp config/router-config.static.json $(WORK)/router-config.json
	docker run --rm \
		-e JAVA_TOOL_OPTIONS=-Xmx$(BUILD_HEAP) \
		-v "$(WORK):/var/opentripplanner" \
		$(OTP_IMAGE) --build --save

## Välj router-config (RT=0 = utan realtid)
router:
ifeq ($(RT),0)
	cp config/router-config.static.json $(WORK)/router-config.json
else
	@test -n "$(TRAFIKLAB_RT_KEY)" || (echo "Sätt TRAFIKLAB_RT_KEY i .env, eller kör med RT=0" && exit 1)
	cp config/router-config.json $(WORK)/router-config.json
endif

## Stoppa om grafen är äldre än datan (t.ex. om make graph misslyckats)
check-graph:
	@test -f $(WORK)/graph.obj || (echo "Ingen graf – kör make graph" && exit 1)
	@stale=$$(find $(WORK)/stockholm.osm.pbf $(WORK)/sl-gtfs.zip config/build-config.json -newer $(WORK)/graph.obj 2>/dev/null); \
	if [ -n "$$stale" ] && [ -z "$(FORCE)" ]; then \
	  echo "Grafen ($$(date -r $(WORK)/graph.obj '+%Y-%m-%d %H:%M')) är äldre än:"; echo "$$stale" | sed 's/^/  /'; \
	  echo "Kör make graph (eller FORCE=1 make serve för att köra ändå)."; exit 1; fi

## Starta OTP lokalt på http://localhost:$(PORT)
serve: check-graph router
	docker run --rm -it --name otp \
		-p $(PORT):8080 \
		-e JAVA_TOOL_OPTIONS=-Xmx$(SERVE_HEAP) \
		-e TRAFIKLAB_RT_KEY \
		-v "$(WORK):/var/opentripplanner" \
		$(OTP_IMAGE) --load --serve

## Resesöket (SL-stil) på http://localhost:$(WEB_PORT) – kör make serve i ett annat fönster
web:
	OTP_URL=http://localhost:$(PORT) WEB_PORT=$(WEB_PORT) python3 web/serve.py

## Röktest (utan realtid). SMOKE_IMAGE=<image> testar en färdig image i stället för work/
smoke:
	scripts/smoke.sh

## Bygg deploybar image med grafen inbakad
image:
	docker build --build-arg OTP_VERSION=$(OTP_VERSION) -f docker/Dockerfile -t $(IMAGE) .

## Kör den färdiga imagen lokalt (som på NAS/Fly)
run-image:
	docker run --rm -it -p $(PORT):8080 \
		-e JAVA_TOOL_OPTIONS=-Xmx$(SERVE_HEAP) \
		-e TRAFIKLAB_RT_KEY \
		$(IMAGE)

## Hämta nattens färdiga image från GitHub (graf inbakad) – ingen egen grafbyggning behövs
pull:
	docker pull $(GHCR_IMAGE)

## Kör nattens image lokalt på http://localhost:$(PORT) (med realtid om TRAFIKLAB_RT_KEY finns i .env)
run-ghcr: pull
	$(MAKE) run-image IMAGE=$(GHCR_IMAGE)

clean:
	rm -rf work cache

print-%:
	@echo $($*)
