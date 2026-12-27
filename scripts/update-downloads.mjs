import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const owner = 'McVaxius';
const github = 'https://github.com';
const api = 'https://api.github.com';
const token = process.env.GH_TOKEN ?? execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const formatCount = new Intl.NumberFormat('en-US');
const readmePath = new URL('../README.md', import.meta.url);
const activityPath = new URL('../assets/directory-v1/contributions.svg', import.meta.url);
const totalsPaths = ['totals.svg', 'totals-mobile.svg'].map(
  name => new URL('../assets/directory-v1/' + name, import.meta.url),
);
const dayInMs = 86_400_000;
const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const packageExtension = /\.(?:zip|7z|rar|tar\.(?:gz|bz2|xz)|tgz|exe|msi|msix|appimage|dmg|pkg|deb|rpm|apk)$/i;
const sourceArchive = /(?:^|[._-])(?:source|sources|src)(?:[._-]|$)/i;

function escapeMarkup(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function getPages(path) {
  const items = [];
  const firstPage = new URL(path, api);
  firstPage.searchParams.set('per_page', '100');

  for (let next = firstPage.href; next;) {
    const response = await fetch(next, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`GitHub returned ${response.status} for ${next}`);
    }
    items.push(...await response.json());
    next = response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  }

  return items;
}

async function getActivity() {
  const url = github + '/users/' + owner + '/contributions';
  const response = await fetch(url, {
    headers: { 'Accept-Language': 'en-US' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error('GitHub returned ' + response.status + ' for ' + url);
  }

  const html = await response.text();
  const tooltips = new Map(
    [...html.matchAll(/<tool-tip\b[^>]*\bfor="(contribution-day-component-[\w-]+)"[^>]*>\s*(No|[\d,]+) contributions?\b/g)]
      .map(([, id, value]) => [id, value === 'No' ? 0 : Number(value.replaceAll(',', ''))]),
  );
  const cells = /<td\b(?=[^>]*\bdata-date="(\d{4}-\d{2}-\d{2})")(?=[^>]*\bdata-level="([0-4])")(?=[^>]*\bid="(contribution-day-component-[\w-]+)")[^>]*>/g;
  const days = [...html.matchAll(cells)].map(([, date, level, id]) => ({
    date,
    time: Date.parse(date + 'T00:00:00Z'),
    level: Number(level),
    count: tooltips.get(id),
  })).sort((a, b) => a.time - b.time);

  if (
    days.length < 360 ||
    days.length > 371 ||
    days.some((day, i) => !Number.isFinite(day.count) || day.time !== days[0].time + i * dayInMs)
  ) {
    throw new Error('The public GitHub contribution grid did not contain a full year of activity');
  }
  return days;
}

function activityMarkup(days) {
  const start = days[0].time - new Date(days[0].time).getUTCDay() * dayInMs;
  const interval = 14.55;
  const weeks = Math.floor((days.at(-1).time - start) / (7 * dayInMs)) + 1;
  const x = (900 - ((weeks - 1) * interval + 11.2)) / 2 + 5;
  const colors = ['#243234', '#25473c', '#376852', '#508a6d', '#7abd92'];
  const months = new Map();
  const tiles = days.map(day => {
    const offset = (day.time - start) / dayInMs;
    const column = Math.floor(offset / 7);
    const monthKey = day.date.slice(0, 7);
    const month = months.get(monthKey) ?? { column, firstDay: day.time, span: 0 };
    month.span += 1;
    months.set(monthKey, month);

    const left = (x + column * interval).toFixed(2);
    const top = (41 + (offset % 7) * interval).toFixed(2);
    const label = day.date + ': ' + formatCount.format(day.count) + ' contributions';
    return `  <rect x="${left}" y="${top}" width="11.2" height="11.2" rx="2.1" fill="${colors[day.level]}"><title>${label}</title></rect>`;
  });

  const monthTicks = [];
  let lastColumn = -3;
  for (const month of months.values()) {
    if (month.span < 8 || month.column - lastColumn < 2) continue;
    const left = (x + month.column * interval).toFixed(2);
    monthTicks.push(`  <text class="activity-tick" x="${left}" y="27">${monthLabel.format(month.firstDay)}</text>`);
    lastColumn = month.column;
  }
  const weekdays = [['Mon', 1], ['Wed', 3], ['Fri', 5]].map(([name, row]) => (
    `  <text class="activity-tick" x="${(x - 9).toFixed(2)}" y="${(51 + row * interval).toFixed(2)}" text-anchor="end">${name}</text>`
  ));
  const legend = colors.map((color, i) => (
    `  <rect x="${(724 + i * 14.5).toFixed(1)}" y="143" width="10.4" height="10.4" rx="1.8" fill="${color}"/>`
  ));
  return [
    ...monthTicks, ...weekdays, ...tiles,
    '  <text class="activity-tick" x="715" y="153" text-anchor="end">Less</text>',
    ...legend,
    '  <text class="activity-tick" x="799" y="153">More</text>',
  ].join('\n');
}

const [repositories, days] = await Promise.all([
  getPages('/users/' + owner + '/repos?type=owner'),
  getActivity(),
]);
let packages = 0;
let assets = 0;
let publicRepositories = 0;

for (const repo of repositories) {
  if (repo.private || repo.owner.login !== owner) continue;

  publicRepositories += 1;
  const releases = await getPages('/repos/' + owner + '/' + encodeURIComponent(repo.name) + '/releases');
  for (const release of releases) {
    if (release.draft || !release.published_at) continue;

    for (const asset of release.assets) {
      assets += asset.download_count;
      if (packageExtension.test(asset.name) && !sourceArchive.test(asset.name)) {
        packages += asset.download_count;
      }
    }
  }
}

const values = {
  packages: formatCount.format(packages),
  assets: formatCount.format(assets),
  repositories: formatCount.format(publicRepositories),
};
const readme = await readFile(readmePath, 'utf8');
const totalsImage = /(<img src="assets\/directory-v1\/totals\.svg" width="100%" alt=")[^"]*(")/g;
if ([...readme.matchAll(totalsImage)].length !== 1) {
  throw new Error('The README needs exactly one repository totals image');
}
const alt = `${values.packages} package downloads. ${values.assets} release asset downloads. ${values.repositories} public repositories.`;

const activity = await readFile(activityPath, 'utf8');
const activityBlock = /<!-- activity:start -->[\s\S]*?<!-- activity:end -->/g;
if ([...activity.matchAll(activityBlock)].length !== 1) {
  throw new Error('The activity SVG needs exactly one grid block');
}

const outputs = [
  [readmePath, readme, readme.replace(totalsImage, (_, first, last) => first + escapeMarkup(alt) + last)],
  [activityPath, activity, activity.replace(activityBlock, () => (
    `<!-- activity:start -->\n${activityMarkup(days)}\n  <!-- activity:end -->`
  ))],
];
const totalFields = /(<text\b[^>]*\bid="total-(packages|assets|repositories)"[^>]*>)\d[\d,]*(<\/text>)/g;
for (const path of totalsPaths) {
  const svg = await readFile(path, 'utf8');
  const metrics = [...svg.matchAll(totalFields)];
  if (metrics.length !== 3 || new Set(metrics.map(match => match[2])).size !== 3) {
    throw new Error('A totals SVG is missing one or more counts');
  }
  outputs.push([path, svg, svg.replace(totalFields, (_, first, key, last) => first + values[key] + last)]);
}
for (const [path, previous, updated] of outputs) {
  if (previous !== updated) await writeFile(path, updated);
}
console.log('Refreshed ' + values.repositories + ' public repositories and ' + days.length + ' contribution dates.');
