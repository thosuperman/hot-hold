import "dotenv/config";
import { loadConfig } from "./config.js";
import { createLogger } from "./observability/logger.js";
import { createHotHoldServer } from "./server.js";

const config = loadConfig();
const logger = createLogger("hot-hold");
const server = createHotHoldServer({ config, logger });

server.httpServer.listen(config.PORT, () => logger.info("Hot Hold is open", { port: config.PORT }));

const stop = async () => {
  logger.info("Closing");
  await server.close();
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
