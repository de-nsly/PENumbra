#!/usr/bin/env node
/* ================================================================
   tools/harness/make-fixtures.mjs — (re)writes tools/harness/fixtures/
   The committed test scenes, generated from fixture-defs.mjs so each one
   can be rebuilt and reviewed rather than being an opaque saved file:

     fixtures/curves.pen      the demo mesh + OBJ curves (Curves layers)
     fixtures/demo-fills.pen  the demo mesh + the fixture fill layers

   Both are ordinary version-2 .pen files and open in the app too.

     node tools/harness/make-fixtures.mjs

   Changing a fixture changes what the goldens solve: re-capture the
   goldens that use it (tools/harness/README.md) in the same commit.
   ================================================================ */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { curvesScene, demoFillsScene } from './fixture-defs.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
mkdirSync(DIR, { recursive: true });
for (const [name, scene] of [['curves.pen', curvesScene()], ['demo-fills.pen', demoFillsScene()]]){
  writeFileSync(path.join(DIR, name), JSON.stringify(scene, null, 1) + '\n');
  console.log('wrote ' + path.join('tools/harness/fixtures', name));
}
