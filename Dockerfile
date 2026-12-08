FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY backend-takehome-fhir-resources.txt ./
RUN mkdir -p data
EXPOSE 3000
CMD ["npm", "start"]
