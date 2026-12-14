;(() => {
  if (!['weibo.com', 'www.weibo.com', 's.weibo.com'].includes(location.hostname) || window.__wgReader)
    return
  window.__wgReader = true
  const getLink = (card) => {
    for (const a of card.querySelectorAll('a[href]')) {
      try {
        const u = new URL(a.href)
        if (/^(www\.)?weibo\.com$/.test(u.host) && /^\/\d+\/[a-zA-Z0-9]{6,24}$/.test(u.pathname))
          return 'https://weibo.com' + u.pathname
      } catch {}
    }
  }
  function scan() {
    for (const card of document.querySelectorAll('article,div[action-type="feed_list_item"]')) {
      let head = card.querySelector('header,.from') || card
      if (head.querySelector('.wg-read') || !getLink(card)) continue
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'wg-read'
      b.innerText = '读取归档'
      b.title = '在 WeiboGreen 中展开全文、选择版本并下载'
      b.style.cssText =
        'display:inline-flex;align-items:center;cursor:pointer;flex-shrink:0;color:#db5800;background:#fff4e8;border:1px solid #ffd4b3;border-radius:20px;font:13px Microsoft YaHei;padding:5px 11px;margin:4px 10px;white-space:nowrap;vertical-align:middle'
      b.onclick = (e) => {
        e.stopPropagation()
        e.preventDefault()
        let link = getLink(card)
        if (link && e.isTrusted) window.chrome.webview.postMessage(link)
      }
      head.appendChild(b)
    }
  }
  let queued = false
  new MutationObserver(() => {
    if (!queued) {
      queued = true
      setTimeout(() => {
        queued = false
        scan()
      }, 400)
    }
  }).observe(document.body, { subtree: true, childList: true })
  scan()
})()
