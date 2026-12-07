FROM node:22-alpine
WORKDIR /app
RUN apk upgrade --no-cache libcrypto3 libssl3
COPY package*.json ./
RUN npm ci
COPY . .
EXPOSE 3001 5173
CMD ["npm", "run", "dev"]
