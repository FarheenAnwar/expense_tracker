FROM node:22-slim

WORKDIR /usr/src/app
# MALLOC_MMAP_THRESHOLD_ makes freed memory go straight back to the OS,
# so the pod's memory falls again after the HPA stress test
ENV NODE_ENV=production \
    MALLOC_MMAP_THRESHOLD_=65536

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js ./

EXPOSE 3000
USER node
CMD ["node", "--expose-gc", "server.js"]
