FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production PORT=3000 DB_FILE=/app/data/karta.db
VOLUME /app/data
EXPOSE 3000
CMD ["node", "server/index.js"]
