/** What each kind of plan is for, in the owner's words. Shown under Subscription and on the website. */
export const PLAN_KIND = {
  counter: { title: 'Stall', text: 'For shops, stalls and takeaways that bill at one counter.', has: ['Bill from a phone: list, pictures or item codes', 'Bluetooth, USB or Wi-Fi printer, or WhatsApp bills', 'Customer touch screen with order numbers', 'Daily and bill-by-bill reports', 'Staff logins'] },
  restaurant: { title: 'Restaurant', text: 'For restaurants, dhabas and hotels with tables.', has: ['Everything in Stall', 'Tables, sections and waiters’ phones', 'Kitchen screen and KOT printers', 'QR menu and ordering at the table', 'Guest requests, cleaning and permissions for each role'] },
};
