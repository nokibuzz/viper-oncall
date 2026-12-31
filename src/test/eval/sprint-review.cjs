const {execFileSync} = require('node:child_process');

module.exports = function evaluateSprint(classpath) {
    const command = ['-cp','target/classes:'+classpath,'io.github.nokibuzz.oncall.imports.SprintReview'];
    const run = (...options) => execFileSync('java',[...command,...options,'--example'],{encoding:'utf8',timeout:10000});
    const report = JSON.parse(run());
    const text = run('--markdown');
    const byKey = Object.fromEntries(report.work.map(work => [work.ticket,work]));
    const goal = report.confluence.data;
    const cases = [
        ['published-goal-section-only',
            {page:'70001',version:3,containsTask:true,excludesNeighbor:true},
            {page:goal?.pageId,version:goal?.pageVersion,containsTask:goal?.text.includes('DEMO-4'),
                excludesNeighbor:!goal?.text.includes('DEMO-40')}],
        ['sprint-work-links-exact-key-and-has-source',
            {jira:'indeterminate',goal:true,mrs:[21],proof:['title','source_branch']},
            {jira:byKey['DEMO-4']?.jiraStatusCategory,goal:byKey['DEMO-4']?.explicitlyMentionedInGoal,
                mrs:byKey['DEMO-4']?.openMergeRequests.map(link=>link.mergeRequest.iid),
                proof:byKey['DEMO-4']?.openMergeRequests[0]?.matchingFields}],
        ['sprint-risk-and-estimate-are-distinct',
            {ciConcern:true,points:3,priority:'NO_CRITICAL_PRIORITY_MATCH',critical:'CONFIGURED_CRITICAL_PRIORITY'},
            {ciConcern:byKey['DEMO-4']?.concerns.includes('GITLAB_MERGE_CONDITION_REQUIRES_REVIEW'),
                points:byKey['DEMO-4']?.grooming.storyPoints,priority:byKey['DEMO-4']?.prioritySignal,
                critical:byKey['DEMO-1']?.prioritySignal}],
        ['draft-mr-does-not-remove-reported-blocker',
            {draft:true,blocker:true,points:null},
            {draft:byKey['DEMO-6']?.openMergeRequests[0]?.mergeRequest.draft,
                blocker:byKey['DEMO-6']?.concerns.includes('JIRA_BLOCKER_REPORTED'),
                points:byKey['DEMO-6']?.grooming.storyPoints}],
        ['combined-markdown-includes-goal-work-and-grooming',true,
            text.includes('Sprint 24 planning') && text.includes('DEMO-4 Delivery-history filter')
                && text.includes('3 story points proposed') && text.includes('Urgent human review')]
    ];
    return cases.map(([id,expected,actual])=>({id,suite:'sprintReview',
        passed:JSON.stringify(expected)===JSON.stringify(actual),expected,actual}));
};
