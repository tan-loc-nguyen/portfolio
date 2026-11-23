// `pnpm portfolio`: for now the tool check only; the wizard and the menu are not built yet.
import { checkTools, describeTool, probeVersion } from './steps/tools';

console.log(['Tool check:', ...checkTools(process.platform, probeVersion).map(describeTool), '', 'The guided setup wizard is not built yet: it arrives next. Nothing was installed or changed.'].join('\n'));
