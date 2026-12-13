/** Expense accounts the GL classifier may choose from. The model can't invent an account outside this list. */
export const CHART_OF_ACCOUNTS = {
  '5101-inventory-materials': 'Inventory purchases, raw materials and construction supplies',
  '5201-professional-services': 'Legal, accounting, consulting and other professional services',
  '5301-utilities': 'Electricity, water, internet and telephone',
  '5401-rent': 'Office, warehouse and equipment rent',
  '5501-fuel-transport': 'Fuel, freight, courier and transport',
  '5601-office-supplies': 'Stationery, cleaning and small office supplies',
  '5701-software-saas': 'Software licenses, SaaS subscriptions and cloud services',
  '5801-maintenance-repairs': 'Maintenance and repair of buildings, vehicles and equipment',
  '5901-other-expenses': 'Anything that fits no other account',
} as const;

export type GlAccount = keyof typeof CHART_OF_ACCOUNTS;
export const GL_ACCOUNTS = Object.keys(CHART_OF_ACCOUNTS) as [GlAccount, ...GlAccount[]];
