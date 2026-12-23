// @ts-check
import { verifyPortfolioExportCli } from './verify-export-cli.mts';

const status = await verifyPortfolioExportCli(process.argv.slice(2));
if (status !== 0) process.exitCode = status;
