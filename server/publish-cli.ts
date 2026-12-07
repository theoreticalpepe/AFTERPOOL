import { GitDataPublisher } from './publication.js';

async function main() {
  const candidateDataDir = process.argv[2];
  if (!candidateDataDir) throw new Error('Candidate data directory is required.');
  const repositoryDir = process.cwd();
  const publisher = new GitDataPublisher({
    repositoryDir,
    candidateDataDir,
    token: process.env.GH_TOKEN,
  });
  const result = await publisher.publish(
    process.env.AFTERPOOL_PUBLISH_MESSAGE ?? 'AFTERPOOL: update persisted research data',
  );
  console.log(JSON.stringify(result));
  if (result.status === 'conflict' || result.status === 'validation_failed') {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  let message = error instanceof Error ? error.message : 'AFTERPOOL data publication failed.';
  const token = process.env.GH_TOKEN;
  if (token) message = message.split(token).join('[REDACTED]');
  console.error(message.replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi, '[REDACTED]'));
  process.exitCode = 1;
});
