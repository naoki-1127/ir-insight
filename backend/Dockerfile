FROM node:20

WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .

#ビルド時のためにダミーの情報にする
RUN MIGRATION_DATABASE_URL=postgresql://dummy:dummy@localhost:5432/dummy npx prisma generate

CMD ["npm", "run", "dev"]