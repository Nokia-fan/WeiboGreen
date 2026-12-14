// Runs only in the isolated Weibo service view after a verified local save.
async function removeSavedFavorite(mid, uid) {
  const account = () =>
    String(window.$CONFIG?.user?.idstr || window.$CONFIG?.user?.id || window.$CONFIG?.uid || '')
  if (
    location.origin !== 'https://weibo.com' ||
    !/^\d{6,24}$/.test(mid) ||
    !/^[1-9]\d{3,}$/.test(uid) ||
    account() !== uid
  )
    return 'account'
  const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
  const get = async () => {
    const r = await fetch('/ajax/statuses/show?id=' + mid, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) throw Error()
    let s = await r.json()
    if (s.data && !s.mid) s = s.data
    if (String(s.idstr || s.mid || s.id) !== mid) throw Error()
    if (s.favorited === true || s.favorited === 1 || s.favorited === '1') return true
    if (s.favorited === false || s.favorited === 0 || s.favorited === '0') return false
    throw Error()
  }
  let active
  try {
    active = await get()
  } catch {
    return 'check'
  }
  if (!active) return 'absent'
  if (account() !== uid) return 'account'
  const csrf = document.cookie.split(/;\s*/).find((c) => c.startsWith('XSRF-TOKEN='))
  if (!csrf) return 'account'
  try {
    const r = await fetch('/ajax/statuses/destoryFavorites', {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        ...headers,
        'X-XSRF-TOKEN': decodeURIComponent(csrf.slice('XSRF-TOKEN='.length)),
        'Content-Type': 'application/json;charset=UTF-8',
      },
      body: JSON.stringify({ id: mid }),
    })
    const v = await r.json()
    if (!r.ok || Number(v.ok) !== 1) return 'rejected'
    if (
      String(v.status?.idstr || v.status?.mid || v.status?.id) === mid &&
      v.status?.favorited === false
    )
      return 'removed'
    if (account() === uid && !(await get())) return 'removed'
  } catch {}
  return 'unknown'
}
