# Frontend Dockerfile for rfd-site

# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

# Build the application
RUN npm run build

# Production stage
FROM node:22-alpine AS runner

WORKDIR /app

# Copy package files
COPY --from=builder /app/package*.json ./

# Install ALL dependencies (React Router needs dev deps to run serve)
RUN npm ci

# Copy built application from builder
COPY --from=builder /app/build ./build

# Create symlink for the expected server path
RUN ln -s /app/build/server/nodejs_eyJydW50aW1lIjoibm9kZWpzIn0/index.js /app/build/server/index.js

# Expose port 3000
EXPOSE 3000

# Set NODE_ENV to production
ENV NODE_ENV=production
ENV PORT=3000

# Use React Router's serve command from the installed package
CMD ["npx", "@react-router/serve", "./build/server/index.js"]
