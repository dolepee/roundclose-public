'use strict';

const views = [['board', '/', 'Payout board'], ['organizer', '/organizer', 'Organizer worksheet'], ['reviewer', '/review', 'Reviewer desk']];
const isCustomReviewPath=path=>typeof path==='string'&&/^\/review\/round\/[a-f0-9]{32}$/.test(path);
function navigation(current,{customBoard=false,customReviewPath}={}) {
 const reviewHref=isCustomReviewPath(customReviewPath)?customReviewPath:'/review';
 return '<nav class="round-nav" aria-label="RoundClose">' + views.map(([id, href, name]) =>
  '<a href="' + (id==='reviewer'?reviewHref:href) + '"' + (id === current && !(id==='board'&&customBoard) ? ' aria-current="page"' : '') + '>' +
  (id==='board'&&customBoard?'Default payout board':name) + '</a>'
 ).join('') + '</nav>';
}
module.exports = {navigation,isCustomReviewPath};
