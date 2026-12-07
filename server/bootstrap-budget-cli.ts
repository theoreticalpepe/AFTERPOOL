import { bootstrapMonthlyBudget, type BudgetBootstrapInput } from './budget.js';

const REQUIRED_OPTIONS = [
  '--data-dir',
  '--month',
  '--monthly-limit',
  '--safety-buffer',
  '--confirmed-billable-credits',
  '--estimated-http-attempts',
  '--unsettled-reserved-requests',
  '--reconciliation-reference',
] as const;

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const dataDirectory = options['--data-dir'];
  if (!dataDirectory) throw new Error('--data-dir is required.');

  const input: BudgetBootstrapInput = {
    month: requiredOption(options, '--month'),
    monthlyLimit: parseIntegerOption(options, '--monthly-limit', 1),
    safetyBuffer: parseIntegerOption(options, '--safety-buffer', 0),
    confirmedBillableCredits: parseIntegerOption(options, '--confirmed-billable-credits', 0),
    estimatedHttpAttempts: parseIntegerOption(options, '--estimated-http-attempts', 0),
    unsettledReservedRequests: parseIntegerOption(options, '--unsettled-reserved-requests', 0),
    reconciliationReference: requiredOption(options, '--reconciliation-reference'),
  };
  const now = new Date();
  if (input.month !== now.toISOString().slice(0, 7)) {
    throw new Error(`--month must be the current UTC month (${now.toISOString().slice(0, 7)}).`);
  }
  const result = await bootstrapMonthlyBudget(dataDirectory, input, now.toISOString());
  console.log(JSON.stringify({
    status: result.alreadyInitialized ? 'already_initialized' : 'bootstrapped',
    ...result.record,
  }));
}

function parseOptions(args: string[]): Record<string, string> {
  const options: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name?.startsWith('--') || value === undefined || value.startsWith('--')) {
      throw new Error('Bootstrap options must be provided as --name value pairs.');
    }
    if (!(REQUIRED_OPTIONS as readonly string[]).includes(name)) {
      throw new Error(`Unknown bootstrap option: ${name}`);
    }
    if (name in options) throw new Error(`Bootstrap option was provided more than once: ${name}`);
    options[name] = value;
  }
  for (const name of REQUIRED_OPTIONS) {
    if (!(name in options)) throw new Error(`${name} is required.`);
  }
  return options;
}

function requiredOption(options: Record<string, string>, name: string): string {
  const value = options[name];
  if (!value) throw new Error(`${name} must not be empty.`);
  return value;
}

function parseIntegerOption(
  options: Record<string, string>,
  name: string,
  minimum: number,
): number {
  const text = requiredOption(options, name);
  if (!/^(0|[1-9]\d*)$/.test(text)) {
    throw new Error(`${name} must be a non-negative decimal integer.`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${name} must be a ${minimum === 1 ? 'positive' : 'non-negative'} safe integer.`);
  }
  return value;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Request-budget bootstrap failed.');
  process.exitCode = 1;
});
