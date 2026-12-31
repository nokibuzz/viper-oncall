function normalize(value) {
    return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'dj')
        .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const commonWords = new Set(('a an and about can do for how i in is me of on the to what when with ' +
    'da i ili iz je kako ko koji na o od po se u za proveri proverim pokazi').split(' '));

function searchTerms(text) {
    return [...new Set(normalize(text).split(' ').filter(term => term && !commonWords.has(term)))];
}

function paragraphs(body) {
    return body.trim().split(/\r?\n\s*\r?\n/).filter(Boolean);
}

function matchCount(text, terms) {
    const words = new Set(normalize(text).split(' '));
    return terms.filter(term => words.has(term) ||
        (term.length >= 3 && [...words].some(word => word.startsWith(term)))).length;
}

function knowledgeMatches(articles, text, collection = '') {
    const terms = searchTerms(text);
    if (!terms.length && normalize(text)) return [];
    return articles.filter(article => !collection || article.collection === collection)
        .map(article => {
            const fields = [article.title, article.keywords, article.collection, article.body, article.source, article.owner];
            const weight = fields.reduce((sum, field, index) => sum + matchCount(field, terms) * [8,6,4,2,1,1][index], 0);
            const matches = matchCount(fields.join(' '), terms);
            return {article, weight, matches};
        }).filter(hit => hit.matches === terms.length)
        .sort((a,b) => b.weight - a.weight);
}

function excerpt(article, text) {
    return paragraphs(article.body).map((body,index) => ({body, index, score: matchCount(body, searchTerms(text))}))
        .sort((a,b) => b.score - a.score)[0];
}

function assessCase(card, coverage) {
    const latest = card.latest;
    const dashboard = coverage?.evidence && card.history.find(entry => entry.reference === coverage.evidence);
    if (card.outcome) return {status:'Outcome recorded', dashboard};
    if (latest.kind === 'RECOVERED') return {status:'Recovery evidence · verify user impact', dashboard};
    if (latest.kind === 'IMPACT_ENDED') return {status:'Impact ended · review service recovery', dashboard};
    if (card.conflict && dashboard && coverage.state !== 'Unknown')
        return {status:'Conflicting signals · cause unverified', dashboard};
    if (!coverage || coverage.state === 'Unknown') return {status:'Incomplete coverage', dashboard};
    return {status:'Investigation pending', dashboard};
}

function contains(text, term) {
    return (' ' + text + ' ').includes(' ' + normalize(term) + ' ');
}

function sameScope(left, right) {
    return left.service === right.service && left.environment === right.environment && left.region === right.region;
}

function selectEvidence(b, question, context) {
    const q=normalize(question);
    const here=/\b(ovo|ovaj|this|selected)\b/.test(q);
    const lag=/\b(lag|kasni|kasnjenje|backlog)\b/.test(q);
    const env=/\b(test|prod)\b/.exec(q)?.[1];
    const named=b.coverage.filter(r=>contains(q,r.scope.service));
    const explicit=/\bim [0-9]+\b/.exec(q)?.[0];
    const region=b.coverage.find(r=>contains(q,r.scope.region))?.scope.region;
    const general=/\b(system|sistem\w*|status|inciden\w*|desava|cudno|problema|issues)\b/.test(q);
    const checkScope=s=>(!env||s.environment===env)&&(!region||s.region===region)&&(!named.length||named.some(r=>r.scope.service===s.service));
    let cases=b.cases.filter(c=>checkScope(c.scope));
    let coverage=b.coverage.filter(r=>checkScope(r.scope));
    if(explicit || (here&&!named.length)) {
        cases=cases.filter(c=>explicit?normalize(c.id)===explicit:c.id===context);
        coverage=coverage.filter(r=>cases.some(c=>sameScope(c.scope,r.scope)));
    } else if(lag) {
        const unrecognized=q.replace(/\b(check|proveri|da|li|ima|gde|koji|ko|servis|service|vidim|je|sa|u|na|the|is|any|processing|lag|kasni|kasnjenje|backlog|prod|test)\b/g,'').trim();
        if(!named.length&&unrecognized) cases=[];
        cases=cases.filter(c=>c.history.some(e=>e.source.startsWith('Worker metrics')));
        coverage=coverage.filter(r=>named.length||cases.some(c=>sameScope(c.scope,r.scope)));
    } else if(!named.length&&!general&&!env&&!region) coverage=cases=[];
    else if(!named.length) cases=cases.filter(c=>!c.outcome);
    return {cases, coverage};
}
