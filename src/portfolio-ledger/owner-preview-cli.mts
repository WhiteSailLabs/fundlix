import { isAbsolute } from 'node:path';
import { portfolioDayHasArrived } from './allocation.mts';
import { projectPortfolioLookThrough } from './portfolio-look-through.mts';
import { createOwnerPortfolioTool, readPrivatePortfolioJson } from './statement.mts';

type Preview =
  | Awaited<ReturnType<ReturnType<typeof createOwnerPortfolioTool>>>
  | ReturnType<typeof projectPortfolioLookThrough>;

function emit(result: Preview): 0 | 1 {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return 'status' in result && result.status === 'unavailable' ? 1 : 0;
}

export async function runOwnerPortfolioPreview(args: readonly string[]): Promise<0 | 1 | 2> {
  const [statement, flag, composition] = args;
  if (
    !statement ||
    !isAbsolute(statement) ||
    !(
      args.length === 1 ||
      (args.length === 3 && flag === '--composition' && composition && isAbsolute(composition))
    )
  ) {
    process.stderr.write(
      'Usage: node scripts/owner-portfolio-preview.mjs /absolute/private-snapshot.json [--composition /absolute/composition.json]\n'
    );
    return 2;
  }
  // Only the local operator that owns the private files may supply their paths.
  if (composition) {
    let result: Preview;
    try {
      const projection = projectPortfolioLookThrough(
        await readPrivatePortfolioJson(statement),
        await readPrivatePortfolioJson(composition)
      );
      result = portfolioDayHasArrived(projection.holdingsAsOf, Date.now())
        ? projection
        : { status: 'unavailable' };
    } catch {
      result = { status: 'unavailable' };
    }
    return emit(result);
  }
  const local = Object.freeze({});
  return emit(
    await createOwnerPortfolioTool({
      authorize: (context) => (context === local ? 'owner' : null),
      snapshotFile: statement
    })(local)
  );
}
