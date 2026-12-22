import { verifyPortfolioExportCli } from '../../src/portfolio-ledger/verify-export-cli.mts';

// Compile-only: verify positive and negative argv contracts without any CLI invocation at import.
function verifyArgs(args: readonly string[]): Promise<0 | 1> {
  // @ts-expect-error The public entry takes string argv, not a numeric directory.
  void verifyPortfolioExportCli([123]);
  return verifyPortfolioExportCli(args);
}
void verifyArgs;
