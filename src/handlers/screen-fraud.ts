import { screenForFraud } from '../agents/fraud-screen';
import type { Invoice } from '../domain/invoice';
import { bedrockModel } from '../shared/aws';

export const handler = (invoice: Invoice) => screenForFraud(bedrockModel(), invoice);
