FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json server.mjs ./
RUN npm install --omit=dev
EXPOSE 8080
CMD ["node", "server.mjs"]
