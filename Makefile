.PHONY: help build build-api build-site up down restart logs logs-api logs-site logs-postgres clean status

help:
	@echo "Oxide RFD Docker Setup"
	@echo ""
	@echo "make build       - Build both images"
	@echo "make build-api   - Build API image"
	@echo "make build-site  - Build Site image"
	@echo "make up          - Start services"
	@echo "make down        - Stop services"
	@echo "make logs        - View all logs"
	@echo "make status      - Show status"
	@echo "make clean       - Remove everything"

build: build-api build-site

build-api:
	@echo "Building rfd-api..."
	docker build -t rfd-api:latest -f rfd-api/Dockerfile rfd-api

build-site:
	@echo "Building rfd-site..."
	docker build -t rfd-site:latest -f rfd-site/Dockerfile rfd-site

up:
	docker-compose up -d

down:
	docker-compose down

restart:
	docker-compose restart

logs:
	docker-compose logs -f

logs-api:
	docker-compose logs -f rfd-api

logs-site:
	docker-compose logs -f rfd-site

logs-postgres:
	docker-compose logs -f postgres

status:
	docker-compose ps

clean:
	docker-compose down -v
	docker rmi rfd-api:latest rfd-site:latest 2>/dev/null || true
