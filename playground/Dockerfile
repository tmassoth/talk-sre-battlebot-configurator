FROM node:20-alpine
WORKDIR /app

ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

COPY server ./server
COPY public ./public

EXPOSE 3003
USER node
CMD ["node", "server/index.js"]
