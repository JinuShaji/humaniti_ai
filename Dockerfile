FROM node:22-slim

WORKDIR /app

# Install dependencies
COPY package.json ./
COPY server/package.json ./server/
COPY server/package-lock.json ./server/
COPY client/package.json ./client/
COPY client/package-lock.json ./client/
RUN npm --prefix server ci --omit=dev && npm --prefix client ci

# Copy application source
COPY server ./server
COPY client ./client

# Build React frontend into client/dist
RUN npm --prefix client run build

ENV NODE_ENV=production
ENV PORT=4000
EXPOSE 4000

CMD ["node", "server/src/index.js"]
