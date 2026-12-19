# Marketday

A supermarket management website for inventory, billing, sales, and production counts.

## Project structure

- `frontend/` contains the Vite website, `.env`, `src/`, `assets/`, `public/`, and its npm files.
- `backend/` contains the Node API, MongoDB integration, and its npm files.
- Root `Dockerfile`, `Dockerfile.api`, `docker-compose.yml`, and `Jenkinsfile` run and deploy the services.
- `frontend/nginx.conf` serves the built frontend and proxies `/api` requests to the backend.

## Local development

Start MongoDB on `localhost:27017`. In one terminal, run `npm ci` and `npm run dev` from `backend/`. In another terminal, run `npm ci` and `npm run dev` from `frontend/`. The frontend dev server proxies API requests to `localhost:3000`.

Build the website with `npm run build` from `frontend/`.

## Deploy with Docker Compose

Install Docker Engine and the Docker Compose plugin on the host, copy or clone this repository, then run these commands from the project root:

```sh
docker compose up --build -d
docker compose logs -f
```

Open `http://<server-address>:8080`. Set `PORT` in the environment to change the host port. For a public deployment, point a domain at the host and put an HTTPS reverse proxy such as Caddy or Nginx in front of this port. The app, API, and MongoDB run as separate containers; only the frontend port is published, and MongoDB data persists in the `mongodb_data` volume. After updating the code, run `docker compose up --build -d` again. Stop the services with `docker compose down`; add `--volumes` only when you intend to erase database data.

On first launch, create the administrator account in the setup screen with a unique username and a password of at least 10 characters. The administrator can create administrator and staff logins from the GS Store menu under **User accounts**. Staff can create bills and see their own sales; administrators can manage inventory and accounts and view all sales by counter or salesperson.

## Jenkins

Create a Pipeline job for this repository with script path `Jenkinsfile`. The Jenkins agent needs Docker Engine and the Docker Compose plugin, and permission to run Docker commands.

## Features

- Add and edit products, set prices, stock quantities, units, and low stock alerts.
- Change a product's selling price directly from its price cell; existing bills retain the price charged at checkout.
- Import and export products as CSV: `name,sku,category,price,stock,unit,lowStock`.
- Create bills with customer name, multiple items, quantities, discount, tax, and payment method.
- Completing a bill reduces inventory, records the sale, and opens a printable receipt.
- Search sales, filter by date, reprint receipts, and export the current sales filter to CSV.
- Log production for a product and date; production increases stock and appears in production history.
- View daily sales, revenue, production, and low stock items on the overview.

Data is stored in MongoDB when the API is available, with browser storage as an offline fallback.
