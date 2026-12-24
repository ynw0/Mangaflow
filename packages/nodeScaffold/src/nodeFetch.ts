export async function nodeFetch(input: RequestInfo | URL, init?: RequestInit) {
  return fetch(input, init);
}
