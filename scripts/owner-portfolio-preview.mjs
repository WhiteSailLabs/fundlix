import { runOwnerPortfolioPreview } from '../src/portfolio-ledger/owner-preview-cli.mts';

const status = await runOwnerPortfolioPreview(process.argv.slice(2));
if (status !== 0) process.exitCode = status;
