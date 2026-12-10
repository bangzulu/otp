# Deploybar image: OTP + färdigbyggd graf. Samma image körs på Mac, NAS och Fly.
# Grafen måste byggas med samma OTP-version, därför samma OTP_VERSION som i Makefile.
ARG OTP_VERSION=2.10.0
FROM docker.io/opentripplanner/opentripplanner:${OTP_VERSION}

COPY config/router-config.json /var/opentripplanner/router-config.json
COPY work/graph.obj /var/opentripplanner/graph.obj

# Realtidsnyckeln sätts vid körning: -e TRAFIKLAB_RT_KEY=… / fly secrets / .env på NAS:en
ENV JAVA_TOOL_OPTIONS="-Xmx4g"
EXPOSE 8080
CMD ["--load", "--serve"]
