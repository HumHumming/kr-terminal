// Tests of kr map, kr map --changed and kr def --up, on small invented projects.   node map-test.js
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), assert = require('assert');
const KR = path.join(__dirname, '../src/kr.js'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kr-map-'));
const w = (f, t) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const run = (sub, ...a) => cp.spawnSync(process.execPath, [KR, ...a], { cwd: path.join(dir, sub), timeout: 30000, encoding: 'utf8', env: { ...process.env, KR_STATE: path.join(dir, '.state') } });
const git = (sub, ...a) => { const r = cp.spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.autocrlf=false', ...a], { cwd: path.join(dir, sub), encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); };
const has = (r, re, what) => assert(re.test(r.stdout), `${what}: ${r.stdout}${r.stderr}`), not = (r, re, what) => assert(!re.test(r.stdout), `${what}: ${r.stdout}`);
try {
  // --- JavaScript: a name counts only where its file is brought in, and not where a helper of the same name stands
  w('js/src/money.js', 'export function money(v) {\n  return v / 100;\n}\nexport function text(v) {\n  return String(v);\n}\n');
  w('js/src/shop.js', "import * as Cash from './money.js';\nimport { money } from './money';\nexport function priceTag(v) {\n  return money(v) + money.text(v);\n}\n");
  w('js/src/other.js', 'function main(money) {\n  return money(1);\n}\nmain();\n// priceTag(3)\nconst s = "priceTag(4)";\n');
  w('js/src/inner.js', "import { priceTag } from './shop';\nexport function outerOne() {\n  function priceTag() { return 1; }\n  return priceTag();\n}\n");
  w('js/src/page.vue', '<script setup>\nimport { priceTag } from "@/shop";\nconst shown = priceTag(5);\n</script>\n<template><b>{{ shown }}</b></template>\n');
  w('js/src/shop.test.js', "import { priceTag } from './shop';\ntest('a price', () => {\n  priceTag(1);\n});\n");
  let r = run('js', 'map', 'src/money.js'); has(r, /money :1 {2}<- .*priceTag src\/shop\.js:4/, 'an import'); has(r, /text :4 {2}<- priceTag src\/shop\.js:4/, 'a common name, called on its own file'); not(r, /other\.js/, 'not brought in');
  r = run('js', 'def', 'priceTag', '--up', '2'); has(r, /<- src\/page\.vue:3/, 'a Vue page'); has(r, /tests: src\/shop\.test\.js:3$/m, 'the test is named apart, and bringing it in is no use'); not(r.stdout.split('steps up')[1] ? { stdout: r.stdout.split('steps up')[1] } : r, /inner\.js|other\.js/, 'a helper of the same name, a comment and a text are no use');
  r = run('js', 'map'); has(r, /6 code files.*\n\nParts/, 'overview'); has(r, /Tests: 1 files/, 'tests counted'); has(r, /src\/shop\.js.*-> src\/money\.js 2/, 'what uses what');
  // --- always as the files are now
  has(run('js', 'map'), /No file changed since the last look/, 'remembered'); w('js/src/late.js', "import { money } from './money';\nexport function lateOne() {\n  return money(2);\n}\n"); r = run('js', 'map', 'src/money.js'); has(r, /lateOne src\/late\.js:3/, 'a new file'); has(r, /1 files read/, 'only that one is read');
  fs.rmSync(path.join(dir, 'js/src/late.js')); not(run('js', 'map', 'src/money.js'), /late/, 'a deleted file'); fs.writeFileSync(path.join(dir, '.state/map', fs.readdirSync(path.join(dir, '.state/map'))[0]), '{broken'); has(run('js', 'map'), /6 code files/, 'a broken memory is made again');
  // --- C++: a class over several files; the header counts; names of files that are not included do not
  w('c/Car.h', '#pragma once\nclass FWheel;\nclass FCar\n{\npublic:\n\tvoid Steer(float A);\n\tint LoadUp();\n};\n'); w('c/Car.cpp', '#include "Car.h"\nvoid FCar::Steer(float A)\n{\n\tA++;\n}\n'); w('c/CarLoad.cpp', '#include "Car.h"\nint FCar::LoadUp()\n{\n\tSteer(1);\n\treturn 2;\n}\n');
  w('c/Drive.h', '#include "Car.h"\n'); w('c/Drive.cpp', '#include "Drive.h"\nvoid DriveOff(FCar& C)\n{\n\tC.LoadUp();\n}\n'); w('c/Alone.cpp', '#include <vector>\nvoid Alone(Crane& C)\n{\n\tC.LoadUp();\n}\n'); w('c/tool.py', 'def go(c):\n    c.LoadUp()\n');
  w('c/CarTest.cpp', '#include "Car.h"\nTEST(Car, Steers)\n{\n\tFCar C; C.Steer(2);\n}\n');
  r = run('c', 'map', 'CarLoad.cpp'); has(r, /FCar::LoadUp :2 {2}<- DriveOff Drive\.cpp:4$/m, 'through two headers, and only there'); r = run('c', 'def', 'FCar::Steer', '--up', '3'); has(r, /<- FCar::LoadUp {2}CarLoad\.cpp:4\n {4}<- DriveOff {2}Drive\.cpp:4/, 'two steps up'); has(r, /tests: .*CarTest\.cpp/, 'a C++ test');
  // --- Laravel, and what a change reaches
  w('php/app/Models/Order.php', '<?php\nnamespace App\\Models;\nclass Order extends Model\n{\n    public function markPaid(): void\n    {\n        $this->paid = true;\n    }\n}\n');
  w('php/app/Services/Billing.php', '<?php\nnamespace App\\Services;\nuse App\\Models\\Order;\nclass Billing\n{\n    public function charge(Order $order): void\n    {\n        $order->markPaid();\n    }\n}\n');
  w('php/app/Http/PayController.php', '<?php\nuse App\\Services\\Billing;\nclass PayController\n{\n    public function payNow(Billing $billing, Order $o)\n    {\n        $billing->charge($o);\n        return view("orders.show");\n    }\n}\n');
  w('php/routes/web.php', "<?php\nRoute::post('/pay', [PayController::class, 'payNow']);\n"); w('php/resources/views/orders/show.blade.php', '<h1>Order</h1>\n'); w('php/vendor/x/V.php', '<?php class V { function markPaid() {} }');
  w('php/tests/PayTest.php', '<?php\nclass PayTest extends TestCase\n{\n    public function test_pays(): void\n    {\n        $this->order->markPaid();\n    }\n}\n'); w('php/with space é.js', 'function odd() {\n  return 1;\n}\n');
  r = run('php', 'def', 'Order::markPaid', '--up', '3'); has(r, /<- Billing::charge .*:8\n {4}<- PayController::payNow .*:7\n {6}<- routes\/web\.php:2\n {2}tests: PayTest::test_pays/, 'from the model up to the route');
  w('inertia/app/ShowController.php', "<?php\nclass ShowController\n{\n    public function show()\n    {\n        return Inertia::render('Orders/Show', ['a' => 1]);\n    }\n}\n"); w('inertia/resources/js/Pages/Orders/Show.vue', '<script setup>\nimport PriceTag from "@/Components/PriceTag.vue";\n</script>\n<template><PriceTag /></template>\n'); w('inertia/resources/js/Components/PriceTag.vue', '<template><b>1</b></template>\n');
  has(run('inertia', 'map', 'resources/js/Pages/Orders/Show.vue'), /PriceTag\.vue: PriceTag[^]*page:Orders\/Show :1 {2}<- ShowController::show app\/ShowController\.php:6/, 'Inertia: from the controller to the page to the component');
  r = run('php', 'map'); has(r, /app\/Http.*resources 1/, 'a view'); not(r, /resources {2}.*->/, 'words on a page are no code'); not(r, /^ {2}vendor/m, 'vendor stays out');
  assert(run('php', 'map', '--changed').status !== 0, 'without git: an error');
  git('php', 'init', '-q'); git('php', 'add', '-A'); git('php', 'commit', '-qm', 'x'); has(run('php', 'map', '--changed'), /changed since HEAD: 0 files/, 'nothing changed');
  const edit = (f, a, b) => w('php/' + f, fs.readFileSync(path.join(dir, 'php', f), 'utf8').replace(a, b)); edit('app/Models/Order.php', '= true', '= now()'); edit('app/Services/Billing.php', 'function charge', 'function chargeNow'); edit('with space é.js', 'return 1', 'return 2'); w('php/new.php', '<?php\nfunction brandNew() {\n}\n');
  r = run('php', 'map', '--changed'); has(r, /changed since HEAD: 4 files, 4 functions/, 'counts'); has(r, /GONE BUT STILL USED\n {2}Billing::charge \(was in app\/Services\/Billing\.php\) {2}<- app\/Http\/PayController\.php:7/, 'a renamed function that is still called'); has(r, /Order::markPaid .*<- Billing::chargeNow/, 'who uses what was changed'); has(r, /Tests that reach it: PayTest::test_pays/, 'the test to run'); has(r, /brandNew/, 'a new file'); has(r, /odd/, 'a file name with a space');
  has(run('php/app', 'map', '--changed'), /Gone[^\n]*charge|GONE BUT STILL USED\n {2}Billing::charge/, 'from a folder below'); has(run('php', 'map', '--changed=HEAD', 'app/Models'), /: 1 files, 1 functions/, 'one folder, and a commit');
  fs.rmSync(path.join(dir, 'php/app/Models/Order.php')); has(run('php', 'map', '--changed'), /GONE BUT STILL USED[^]*Order::markPaid \(was in app\/Models\/Order\.php\)/, 'a deleted file');
  for (const bad of ['--output=x', '-x', '$(id)']) assert(run('php', 'map', '--changed=' + bad).status !== 0, 'no options for git through the commit: ' + bad); assert(!fs.existsSync(path.join(dir, 'php/x')), 'nothing written'); assert(run('php', 'map', '--changed=nosuch').status !== 0, 'an unknown commit');
  assert.strictEqual(run('php', 'map', 'nofile.php').status, 2, 'a missing file'); fs.mkdirSync(path.join(dir, 'none')); assert.strictEqual(run('none', 'map').status, 1, 'no code');
  console.log('ok: map tests passed');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
