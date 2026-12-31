FROM ghcr.io/agenta-ai/agenta-api:latest

ENV AGENTA_API_PRIVATE_URL=http://api.railway.internal:8001

# Run scheduled maintenance jobs via supercronic (non-root compatible)
CMD ["/usr/local/bin/supercronic", "/app/crontab"]
