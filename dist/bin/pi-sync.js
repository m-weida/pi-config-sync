#!/usr/bin/env node
import { main } from '../src/cli.js';
main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
});
//# sourceMappingURL=pi-sync.js.map