'use strict';

// Works out the GitHub Releases feed. Used at build time by
// electron-builder.config.js; nothing here talks to the network.
// package.json "repository" wins, then "callunaRelease". Placeholders, or
// anything that is not a GitHub owner/repo, mean "no feed".

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const REPOSITORY_URL = /^(?:github:|(?:git\+)?(?:https:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:)?([^/:\s]+)\/([^/\s#]+?)(?:\.git)?\/?$/;

function valid(owner, repo) {
  if (typeof owner !== 'string' || typeof repo !== 'string') return null;
  if (/REPLACE_WITH/i.test(`${owner} ${repo}`) || !OWNER.test(owner) || !REPO.test(repo)) return null;
  return { owner, repo };
}

function resolveFeed(pkg) {
  const repository = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url;
  if (repository) {
    const match = REPOSITORY_URL.exec(repository);
    return match ? valid(match[1], match[2]) : null;
  }
  return valid(pkg?.callunaRelease?.owner, pkg?.callunaRelease?.repo);
}

// `private: false` keeps GH_TOKEN on a user's machine out of the requests.
function publishConfig(pkg) {
  const feed = resolveFeed(pkg);
  return feed ? [{ provider: 'github', ...feed, private: false, releaseType: 'release' }] : null;
}

module.exports = { resolveFeed, publishConfig };
