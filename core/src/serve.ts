import {launch, launchOptions} from './launch.js';
try { await launch(launchOptions(process.argv.slice(2))); }
catch { process.stderr.write('SIP2IM could not start. Check private configuration, database availability and the installation guide. Existing setup state was not reset.\n'); process.exitCode=1; }
