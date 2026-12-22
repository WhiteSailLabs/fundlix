// Workspace compatibility entry; CLI and Data do not depend on the GUI host.
export {
  OWNER_WIND_TOOL_NAMES,
  openOwnerWind,
  prepareOwnerWind
} from '../adapters/wind/owner-host.mts';
export { validateWindQuery, verifyWindResult } from '../adapters/wind/daily-close-contract.mts';
