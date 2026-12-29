// The code that halOS's web page shows as a picture: halos://pair?host=halos.local&code=12345678
export function readPairing(text: string): { address: string; code: string } | null {
  if (!text.startsWith('halos://pair?')) return null
  const said = new URLSearchParams(text.slice(text.indexOf('?') + 1))
  const address = said.get('host')
  const code = said.get('code')
  return address && code ? { address, code } : null
}
