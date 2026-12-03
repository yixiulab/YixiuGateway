const PAGES = {
  nvidia: 'https://build.nvidia.com/settings/api-keys',
  cohere: 'https://dashboard.cohere.com/api-keys',
  cloudflare: 'https://dash.cloudflare.com/'
};

function open(url) {
  chrome.tabs.create({ url });
}

document.getElementById('nvidia').addEventListener('click', () => open(PAGES.nvidia));
document.getElementById('cohere').addEventListener('click', () => open(PAGES.cohere));
document.getElementById('cloudflare').addEventListener('click', () => open(PAGES.cloudflare));
document.getElementById('all').addEventListener('click', () => {
  open(PAGES.nvidia);
  open(PAGES.cohere);
  open(PAGES.cloudflare);
});
