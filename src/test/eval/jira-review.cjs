const {execFileSync} = require('node:child_process');

module.exports = function evaluateJiraReview(classpath) {
    const args = ['-cp', 'target/classes:' + classpath, 'io.github.nokibuzz.oncall.imports.JiraReview'];
    function run(...options) {
        return execFileSync('java', [...args,...options,'--example'],{encoding:'utf8',timeout:10000});
    }
    const report = JSON.parse(run());
    const markdown = run('--markdown');
    const cards = report.incidents.board.cases;
    const prod = cards.find(card=>card.scope.environment==='prod');
    const test = cards.find(card=>card.scope.environment==='test');
    const items = Object.fromEntries(report.grooming.map(item=>[item.key,item]));
    const cases = [
        ['jira-correlates-with-monitoring-in-scope', {
            count:2, prodSources:['checks / ref-login-check','monitor / ref-login-alert','jira / DEMO-1'],
            testSources:['jira / DEMO-2'], conflict:true
        }, {
            count:cards.length,prodSources:prod?.history.map(event=>event.source),
            testSources:test?.history.map(event=>event.source),conflict:prod?.conflict
        }],
        ['critical-jira-priority-routes-to-human-review', {
            urgent:true,state:'CHECK_NEEDED',testUrgent:false,closure:false,impact:'UNVERIFIED'
        }, {
            urgent:prod?.urgent,state:prod?.classification,testUrgent:test?.urgent,
            closure:prod?.actions.includes('RESOLVE'),
            impact:report.incidents.caseReviews.find(item=>item.caseId===prod?.id)?.userImpact
        }],
        ['closed-and-unmapped-tickets-have-no-case', {
            jiraReferences:['DEMO-1','DEMO-2'], missing:['DEMO-3','DEMO-9'], urgentGaps:['DEMO-3']
        }, {
            jiraReferences:report.incidentSources.map(source=>source.ticket),
            missing:report.reviewQueue.map(gap=>gap.key), urgentGaps:report.reviewQueue.filter(gap=>gap.urgentReview).map(gap=>gap.key)
        }],
        ['scores-a-scoped-story-with-ticket-criteria', {
            points:3, objective:'Allow filtering delivery history by state.', criteria:[
                'Selecting delivered shows completed shipments.','Clearing the filter restores the complete list.'
            ]
        }, {
            points:items['DEMO-4']?.storyPoints,objective:items['DEMO-4']?.work.objective,
            criteria:items['DEMO-4']?.work.acceptanceCriteria
        }],
        ['abstains-on-vague-blocked-and-oversized-work', {
            vague:['NEEDS_CLARIFICATION',null],blocked:['NEEDS_CLARIFICATION',null],
            large:['SPLIT_FIRST',null],namesBlocker:true
        }, {
            vague:[items['DEMO-5']?.decision,items['DEMO-5']?.storyPoints],
            blocked:[items['DEMO-6']?.decision,items['DEMO-6']?.storyPoints],
            large:[items['DEMO-8']?.decision,items['DEMO-8']?.storyPoints],
            namesBlocker:items['DEMO-6']?.questions.some(q=>q.includes('DEMO-50'))
        }],
        ['operator-markdown-has-both-workflows', true,
            markdown.includes('Urgent human review') && markdown.includes('3 story points proposed') &&
            markdown.includes('Coverage and input gaps') && markdown.includes('sample-access v1 ¶1')]
    ];
    return cases.map(([id,expected,actual])=>({id,suite:'jiraReview',
        passed:JSON.stringify(expected)===JSON.stringify(actual),expected,actual}));
};
