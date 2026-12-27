import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const owner = 'McVaxius';
const github = 'https://github.com';
const api = 'https://api.github.com';
const token = process.env.GH_TOKEN ?? execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const formatCount = new Intl.NumberFormat('en-US');
const readmePath = new URL('../README.md', import.meta.url);
const chartPath = new URL('../assets/repository-downloads.svg', import.meta.url);
const packageExtension = /\.(?:zip|7z|rar|tar\.(?:gz|bz2|xz)|tgz|exe|msi|msix|appimage|dmg|pkg|deb|rpm|apk)$/i;
const primaryPackage = 'latest.zip';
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

const repositories = await getPages(`/users/${owner}/repos?type=owner`);
const stats = new Map();

for (const repository of repositories) {
  if (repository.private || repository.owner.login !== owner) continue;

  const name = repository.name;
  const releases = await getPages(`/repos/${owner}/${encodeURIComponent(name)}/releases`);
  let assets = 0;
  let packages = 0;
  let latestPackageRelease;

  for (const release of releases) {
    if (release.draft || !release.published_at) continue;
    const shipsPrimaryPackage = release.assets.some(asset => asset.name.toLowerCase() === primaryPackage);
    if (shipsPrimaryPackage && (!latestPackageRelease || release.published_at > latestPackageRelease.published_at)) {
      latestPackageRelease = release;
    }
    for (const asset of release.assets) {
      assets += asset.download_count;
      if (packageExtension.test(asset.name) && !sourceArchive.test(asset.name)) {
        packages += asset.download_count;
      }
    }
  }

  stats.set(name, { name, assets, packages, latestPackageRelease });
}

const totalAssets = [...stats.values()].reduce((total, repo) => total + repo.assets, 0);
const totalPackages = [...stats.values()].reduce((total, repo) => total + repo.packages, 0);
const ranking = [...stats.values()]
  .filter(repo => repo.packages > 0)
  .sort((a, b) => b.packages - a.packages || a.name.localeCompare(b.name, 'en'))
  .slice(0, 10);

const leaderboard = [
  '## Most downloaded',
  '',
  `**${formatCount.format(totalAssets)} release asset downloads** · **${formatCount.format(totalPackages)} package downloads** · ${stats.size} public repos`,
  '',
  '| Repository | Package downloads | Releases |',
  '| :--- | ---: | :--- |',
  ...ranking.map(repo => {
    const url = `${github}/${owner}/${encodeURIComponent(repo.name)}`;
    return `| [${repo.name}](${url}) | ${formatCount.format(repo.packages)} | [View releases](${url}/releases) |`;
  }),
  '',
  'Release asset totals include files such as manifests and icons. Rankings use package downloads, excluding source archives. Counts include prereleases, repeat downloads, and automatic updates.',
].join('\n');

const readme = await readFile(readmePath, 'utf8');
const leaderboardBlock = /<!-- downloads:start -->[\s\S]*?<!-- downloads:end -->/g;
const featuredBlock = /<!-- release-stats:([\w.-]+) -->[\s\S]*?<!-- \/release-stats -->/g;
if ([...readme.matchAll(leaderboardBlock)].length !== 1 || !readme.match(featuredBlock)) {
  throw new Error('README download markers are missing or duplicated');
}

const updatedReadme = readme.replace(leaderboardBlock, () =>
  `<!-- downloads:start -->\n\n${leaderboard}\n\n<!-- downloads:end -->`,
).replace(featuredBlock, (_, name) => {
  const repo = stats.get(name);
  const url = `${github}/${owner}/${encodeURIComponent(name)}`;
  // The public BMR feed publishes multiple products with the same package filename.
  const release = name === 'BMRVariantLoader-Public' ? undefined : repo?.latestPackageRelease;
  const count = repo ? `${formatCount.format(repo.packages)} package downloads · ` : '';
  const tag = release ? escapeMarkup(release.tag_name) : '';
  const line = release
    ? `${count}<a href="${url}/releases/tag/${encodeURIComponent(release.tag_name)}">${tag}${release.prerelease ? ' (prerelease)' : ''}</a>`
    : `${count}<a href="${url}/releases">Releases</a>`;
  return `<!-- release-stats:${name} -->${line}<!-- /release-stats -->`;
});

const chart = await readFile(chartPath, 'utf8');
const chartRowsBlock = /<!-- chart-rows:start -->[\s\S]*?<!-- chart-rows:end -->/g;
const chartCounts = /(<text\b[^>]*\bid="chart-(packages|assets|repositories)"[^>]*>)\d[\d,]*(<\/text>)/g;
const chartCountMatches = [...chart.matchAll(chartCounts)];
if (
  [...chart.matchAll(chartRowsBlock)].length !== 1 ||
  chartCountMatches.length !== 3 ||
  new Set(chartCountMatches.map(match => match[2])).size !== 3
) {
  throw new Error('The downloads chart needs one ranking block and three distinct counts');
}

const displayNames = new Map([
  ['ADS', 'AI Duty Solver'],
  ['LootGoblin', 'Loot Goblin'],
  ['FrenRider', 'Fren Rider'],
  ['BMRVariantLoader-Public', 'BMR Variant Loader'],
  ['HelloFellowHuman', 'Hello Fellow Human'],
  ['ChocoboColourized', 'Chocobo Colourized'],
]);
const metrics = {
  packages: totalPackages,
  assets: totalAssets,
  repositories: stats.size,
};
const chartRows = ranking.slice(0, 5).map((repo, index) => {
  const y = 342 + index * 44;
  const barWidth = (382 * repo.packages / ranking[0].packages).toFixed(1);
  const delay = (0.12 + index * 0.09).toFixed(2);
  const label = displayNames.get(repo.name) ?? repo.name;
  const separator = index ? '<path d="M55 ' + (y - 24) + 'H844" stroke="#303d40" />\n  ' : '';
  return separator + `<g>
    <text x="55" y="${y + 5}" class="row" clip-path="url(#chart-label-space)">${escapeMarkup(label)}</text>
    <rect x="292" y="${y - 5}" width="382" height="8" rx="4" fill="#2a383c" />
    <rect x="292" y="${y - 5}" width="${barWidth}" height="8" rx="4" class="repo-bar" style="--bar-delay:${delay}s" fill="url(#bar)" opacity="${index === 0 ? 1 : 0.81}" />
    <text x="842" y="${y + 5}" text-anchor="end" class="count">${formatCount.format(repo.packages)}</text>
  </g>`;
}).join('\n  ');
const updatedChart = chart
  .replace(chartCounts, (_, opening, metric, closing) => opening + formatCount.format(metrics[metric]) + closing)
  .replace(chartRowsBlock, () => `<!-- chart-rows:start -->\n  ${chartRows}\n  <!-- chart-rows:end -->`);

if (updatedReadme !== readme) {
  await writeFile(readmePath, updatedReadme);
}
if (updatedChart !== chart) {
  await writeFile(chartPath, updatedChart);
}
console.log(`Read ${stats.size} public repos and ${formatCount.format(totalAssets)} release asset downloads.`);
