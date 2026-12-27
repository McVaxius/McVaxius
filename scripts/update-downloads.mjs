import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const owner = 'McVaxius';
const github = 'https://github.com';
const api = 'https://api.github.com';
const token = process.env.GH_TOKEN ?? execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const formatCount = new Intl.NumberFormat('en-US');
const readmePath = new URL('../README.md', import.meta.url);
const packageExtension = /\.(?:zip|7z|rar|tar\.(?:gz|bz2|xz)|tgz|exe|msi|msix|appimage|dmg|pkg|deb|rpm|apk)$/i;
const primaryPackage = 'latest.zip';
const sourceArchive = /(?:^|[._-])(?:source|sources|src)(?:[._-]|$)/i;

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
  const tag = release?.tag_name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const line = release
    ? `${count}<a href="${url}/releases/tag/${encodeURIComponent(release.tag_name)}">${tag}${release.prerelease ? ' (prerelease)' : ''}</a>`
    : `${count}<a href="${url}/releases">Releases</a>`;
  return `<!-- release-stats:${name} -->${line}<!-- /release-stats -->`;
});

if (updatedReadme !== readme) {
  await writeFile(readmePath, updatedReadme);
}
console.log(`Read ${stats.size} public repos and ${formatCount.format(totalAssets)} release asset downloads.`);
