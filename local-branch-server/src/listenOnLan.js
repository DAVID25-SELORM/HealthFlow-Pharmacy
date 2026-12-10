// A server open to the LAN must answer on IPv6 as well as IPv4. Windows usually looks a computer's name up as an IPv6
// address first, so an IPv4-only server leaves other computers waiting until they give up ("The operation has timed out").
export const listenOnLan = (server, port, host, onListening) => {
  if (host !== '0.0.0.0') return server.listen(port, host, onListening)

  const useIpv4Only = (error) => {
    server.off('listening', listening)
    if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EINVAL'].includes(error.code)) throw error
    // IPv6 is switched off on this computer.
    server.listen(port, host, onListening)
  }
  const listening = () => {
    server.off('error', useIpv4Only)
    onListening()
  }
  server.once('error', useIpv4Only)
  server.once('listening', listening)
  return server.listen({ port, host: '::', ipv6Only: false })
}
