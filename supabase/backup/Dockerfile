FROM postgres:15-alpine
USER root
RUN apk add --no-cache age coreutils socat
COPY backup.sh /usr/local/bin/backup
RUN chmod 0755 /usr/local/bin/backup
ENTRYPOINT ["/usr/local/bin/backup"]
CMD ["daemon"]
