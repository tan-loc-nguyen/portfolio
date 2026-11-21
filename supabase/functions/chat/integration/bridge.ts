// TEST ONLY: with the Docker CLI, `functions serve` runs the function in a container behind Kong, and the suite needs two ways
// round that. The fake model on the host is not on the container's loopback (all env.ts accepts as ANTHROPIC_BASE_URL), and
// Kong's `cors` plugin replaces the function's CORS headers, which the hosted gateway does not. Two TCP forwards (a Perl
// script, in the Kong image the stack already has) fix both without changing the function. Plain Node, no workspace imports.

export type DockerNames = ReturnType<typeof dockerNames>;

export function dockerNames(projectId: string) {
  return {
    edge: `supabase_edge_runtime_${projectId}`,
    gateway: `supabase_kong_${projectId}`,
    network: `supabase_network_${projectId}`,
    modelBridge: `chat-it-model-${projectId}`,
    functionBridge: `chat-it-function-${projectId}`,
  };
}

/** `perl -e FORWARD <bind> <port> <host> <port>`. Either side ending ends both (BusyBox `nc` leaves the other side open). */
export const FORWARD = String.raw`
use IO::Socket::INET;
use IO::Select;
my ($bind, $port, $host, $target) = @ARGV;
my $server = IO::Socket::INET->new(LocalAddr => $bind, LocalPort => $port, Listen => 64, ReuseAddr => 1) or die "listen: $!\n";
$SIG{CHLD} = 'IGNORE';
$SIG{PIPE} = 'IGNORE';
while (1) {
  my $in = $server->accept or next;
  if (fork) { close $in; next }
  close $server;
  my $out = IO::Socket::INET->new(PeerAddr => "$host:$target") or exit 1;
  my %other = (fileno($in) => $out, fileno($out) => $in);
  my $select = IO::Select->new($in, $out);
  while (1) {
    for my $from ($select->can_read) {
      sysread($from, my $data, 65536) or exit 0;
      my $sent = 0;
      while ($sent < length $data) {
        $sent += syswrite($other{fileno $from}, $data, length($data) - $sent, $sent) || exit 0;
      }
    }
  }
}
`;

const forward = (name: string, network: string, publish: string[], image: string, args: string[]) => [
  'run', '--detach', '--rm', '--no-healthcheck', '--name', name, '--network', network, ...publish, '--entrypoint', 'perl', image, '-e', FORWARD, ...args,
];

/** Inside the function container's network: its 127.0.0.1:<port> becomes the fake on the host. */
export const modelBridgeArgs = (names: DockerNames, o: { image: string; port: number; host: string }): string[] =>
  forward(names.modelBridge, `container:${names.edge}`, [], o.image, ['127.0.0.1', String(o.port), o.host, String(o.port)]);

/** A free loopback port on the host, forwarded to the edge runtime itself (8081), past Kong. */
export const functionBridgeArgs = (names: DockerNames, o: { image: string }): string[] =>
  forward(names.functionBridge, names.network, ['--publish', '127.0.0.1::9000'], o.image, ['0.0.0.0', '9000', names.edge, '8081']);

/** From `docker port <function bridge> 9000`. Kong strips `/functions/v1`, so the function sees `/chat`. */
export function publishedUrl(dockerPort: string): string {
  const address = /^127\.0\.0\.1:\d+$/m.exec(dockerPort)?.[0];
  if (address === undefined) throw new Error('the function bridge has no loopback port');
  return `http://${address}/chat`;
}

/**
 * Where the fake binds and how a container reaches it. Docker Desktop (macOS, Windows) forwards `host.docker.internal` to the
 * host's loopback. Linux does not, so the fake binds to the network's gateway address (the host, as containers see it).
 */
export function hostRoute(platform: NodeJS.Platform, networkGateway: string): { bind: string; target: string } {
  if (platform !== 'linux') return { bind: '127.0.0.1', target: 'host.docker.internal' };
  const gateway = networkGateway.trim();
  if (gateway === '') throw new Error('the local Docker network has no gateway address');
  return { bind: gateway, target: gateway };
}
