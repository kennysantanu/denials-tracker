FROM postgres:15-alpine
COPY supabase/migrate.sh /migrate.sh
COPY supabase/migrations /migrations
RUN sed -i 's/\r$//' /migrate.sh && chmod 0755 /migrate.sh
ENTRYPOINT ["/bin/sh", "/migrate.sh"]
