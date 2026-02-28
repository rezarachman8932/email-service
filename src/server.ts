import { startServer } from './api/server';
import logger from './utils/logger';

startServer().catch((err) => {
  logger.fatal({ err }, 'Failed to start server');
  process.exit(1);
});
