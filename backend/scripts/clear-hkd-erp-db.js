
const mongoose = require("mongoose");
const path = require("path");
require("dotenv").config({
  path: path.resolve(__dirname, "../.env"),
});

const DB_NAME = "HKD_ERP_DB";

async function clearDatabase() {
  try {
    const uri = process.env.MONGODB_URI;

    if (!uri) {
      throw new Error("MONGODB_URI not found in backend/.env");
    }

    await mongoose.connect(uri, { dbName: DB_NAME });

    const db = mongoose.connection.db;
    const collections = await db.listCollections().toArray();

    console.log(`Connected to: ${DB_NAME}\n`);

    // Safety check: confirm the actual database.
    if (db.databaseName !== DB_NAME) {
      throw new Error("Database name mismatch. Aborting!");
    }

    for (const collection of collections) {
      const name = collection.name;

      if (name === "users") {
        console.log(`SKIPPED: ${name}`);
        continue;
      }

      const result = await db.collection(name).deleteMany({});

      console.log(`DELETED: ${name} | ${result.deletedCount} documents`);
    }

    console.log("\nDatabase cleanup completed!");
  } catch (error) {
    console.error("Cleanup failed:", error.message);
  } finally {
    await mongoose.disconnect();
  }
}

clearDatabase();
