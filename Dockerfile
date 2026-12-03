# NGGame — party game browser (Node + ws, tanpa build step)
FROM node:20-alpine

WORKDIR /app

# Dependensi dulu agar layer cache efektif
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3057
EXPOSE 3057

# Healthcheck memakai node bawaan (alpine tidak punya curl)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3057/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

USER node
CMD ["node", "server.js"]
