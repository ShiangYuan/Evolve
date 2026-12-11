// Minimal test runner. The project pins Node 16 as a dependency (package.json "node"), so `npm test`
// runs on Node 16, which has no `node:test`. This keeps the same `test(name, fn)` shape.
const tests = [];

export function test(name, fn){
    tests.push({ name, fn });
}

export async function run(){
    let failed = 0;
    for (const t of tests){
        try {
            await t.fn();
            console.log(`ok   ${t.name}`);
        }
        catch (e){
            failed++;
            console.log(`FAIL ${t.name}\n     ${String(e && e.stack || e).split('\n').join('\n     ')}`);
        }
    }
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    return failed;
}
