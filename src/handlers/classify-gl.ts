import { classifyGlAccount } from '../agents/gl-classifier';
import type { Invoice } from '../domain/invoice';
import { bedrockModel } from '../shared/aws';

export const handler = (invoice: Invoice) => classifyGlAccount(bedrockModel(), invoice);
