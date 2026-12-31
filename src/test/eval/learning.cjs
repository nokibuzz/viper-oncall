const {execFileSync} = require('node:child_process');

module.exports = function evaluateLearning(classpath) {
    const run = (...options) => execFileSync('java',['-cp','target/classes:'+classpath,
        'io.github.nokibuzz.oncall.imports.LearningReview',...options,'--example'],{encoding:'utf8',timeout:10000});
    const text = run();
    const html = run('--html');
    const cases = [
        ['demo-does-not-approve',text.includes('Potvrđeno 0/4') && text.includes('Potvrđeno 0/2')
            && !text.includes('Proveren uzorak') && !text.includes('--accept')],
        ['urgent-visible-on-open',html.includes('<details open><summary class="summary">HITNO · DEMO-I1')
            && html.includes('DEMO-guide-v2-p3')],
        ['health-conflict-preserved',text.includes('slučaj da · hitno ne · sukob da · Review')],
        ['missing-is-distinct-from-green',text.includes('slučaj ne · hitno ne · sukob ne · Unknown')
            && text.includes('slučaj ne · hitno ne · sukob ne · Green check')],
        ['calendar-and-logged-time',text.includes('proteklo 26 h 0 min · upisano 180 min')],
        ['historical-adjustment-and-blocker',text.includes('predlog · 5 SP (+2 SP)')
            && text.includes('DEMO-Z') && text.includes('predlog · bez ocene')]
    ];
    return cases.map(([id,actual])=>({id,suite:'learning',passed:actual,expected:true,actual}));
};
