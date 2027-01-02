import { guessKitchen, guessVeg, type DraftCategory } from './menuText';

/*
 * Ready-made starter menus. Prices are only a starting point in rupees: the owner sees and changes
 * every one of them before anything is added.
 */
type Template = { id: string; name: string; hint: string; menu: Record<string, string> };

const DRINKS = 'Water Bottle 20, Cool Drink 40, Butter Milk 25, Sweet Lassi 60';
const TEMPLATES: Template[] = [
  { id: 'tiffin', name: 'Tiffins', hint: 'Idli, dosa, vada, tea', menu: {
    Tiffins: 'Idli 30, Vada 35, Idli Vada 40, Poori 45, Upma 30, Pongal 45, Mysore Bonda 35',
    Dosas: 'Plain Dosa 40, Masala Dosa 55, Onion Dosa 55, Rava Dosa 60, Ghee Karam Dosa 70, Paneer Dosa 80, Egg Dosa 60, Set Dosa 50, Uttapam 60',
    'Hot drinks': 'Tea 12, Filter Coffee 20, Badam Milk 30', 'Cold drinks': DRINKS } },
  { id: 'meals', name: 'Meals / mess', hint: 'Thali, rice, curries', menu: {
    Meals: 'Veg Meals 100, Special Veg Thali 150, Chicken Meals 160, Egg Meals 130, Fish Meals 180, Curd Rice 60, Sambar Rice 60',
    Curries: 'Dal Fry 90, Mixed Veg Curry 100, Egg Curry 100, Chicken Curry 160', Extras: 'Extra Rice 30, Chapati 15, Papad 10, Curd 20', 'Cold drinks': DRINKS } },
  { id: 'dhaba', name: 'Dhaba / North Indian', hint: 'Roti, paneer, dal, tandoori', menu: {
    Breads: 'Tandoori Roti 20, Butter Roti 25, Butter Naan 45, Garlic Naan 60, Aloo Paratha 60, Lachha Paratha 50',
    'Veg Curries': 'Dal Tadka 130, Dal Makhani 170, Paneer Butter Masala 210, Kadai Paneer 210, Palak Paneer 200, Aloo Gobi 140, Chana Masala 150',
    'Non-Veg Curries': 'Butter Chicken 260, Chicken Curry 220, Kadai Chicken 240, Mutton Curry 320, Egg Curry 130',
    Tandoori: 'Paneer Tikka 220, Tandoori Chicken (Half) 260, Tandoori Chicken (Full) 480, Chicken Tikka 250', Rice: 'Steamed Rice 80, Jeera Rice 120, Veg Pulao 150, Curd Rice 90', 'Cold drinks': DRINKS } },
  { id: 'biryani', name: 'Biryani house', hint: 'Biryanis, starters', menu: {
    Biryanis: 'Veg Biryani 160, Paneer Biryani 210, Egg Biryani 170, Chicken Dum Biryani (Half) 150, Chicken Dum Biryani (Full) 240, Chicken Fry Biryani 250, Mutton Biryani 340, Prawns Biryani 300',
    Starters: 'Gobi 65 140, Paneer 65 190, Chicken 65 220, Chilli Chicken 220, Chicken Lollipop 230, Apollo Fish 260', Extras: 'Raita 20, Extra Mirchi Ka Salan 20, Double Ka Meetha 70', 'Cold drinks': DRINKS } },
  { id: 'chinese', name: 'Chinese / fast food', hint: 'Noodles, fried rice, rolls', menu: {
    'Fried Rice': 'Veg Fried Rice 90, Egg Fried Rice 100, Chicken Fried Rice 130, Paneer Fried Rice 130, Schezwan Fried Rice 110',
    Noodles: 'Veg Noodles 90, Egg Noodles 100, Chicken Noodles 130, Schezwan Noodles 110', Starters: 'Gobi Manchurian 100, Veg Manchurian 100, Chilli Paneer 150, Chilli Chicken 170, Chicken 65 160',
    'Rolls & snacks': 'Veg Roll 60, Egg Roll 60, Chicken Roll 90, French Fries 80, Veg Momos 80, Chicken Momos 100', 'Cold drinks': DRINKS } },
  { id: 'juice', name: 'Juice & tea stall', hint: 'Tea, juices, shakes', menu: {
    Tea: 'Tea 12, Ginger Tea 15, Lemon Tea 15, Coffee 20, Boost 25, Green Tea 20', Juices: 'Orange Juice 60, Mosambi Juice 60, Watermelon Juice 50, Pineapple Juice 60, Lime Soda 30, Sugarcane Juice 25',
    Shakes: 'Banana Shake 70, Mango Shake 80, Oreo Shake 100, Cold Coffee 80', Snacks: 'Samosa 15, Puff 20, Egg Puff 25, Biscuit 5, Bun Butter 25' } },
  { id: 'cafe', name: 'Bakery & café', hint: 'Cakes, coffee, burgers', menu: {
    Coffee: 'Espresso 80, Cappuccino 120, Latte 130, Cold Coffee 130, Hot Chocolate 140', Bakery: 'Veg Puff 25, Egg Puff 30, Chicken Puff 40, Croissant 90, Brownie 80, Cup Cake 50',
    Cakes: 'Pastry 60, Black Forest (1/2 kg) 350, Butterscotch (1/2 kg) 350, Chocolate Truffle (1/2 kg) 450', 'Burgers & sandwiches': 'Veg Burger 80, Chicken Burger 120, Veg Sandwich 80, Grilled Cheese Sandwich 100, Chicken Sandwich 120', 'Cold drinks': 'Water Bottle 20, Cool Drink 40, Lime Soda 50' } },
  { id: 'sweets', name: 'Sweets & chaat', hint: 'Chaat, mithai, snacks', menu: {
    Chaat: 'Pani Puri 30, Bhel Puri 40, Sev Puri 40, Dahi Puri 50, Samosa Chaat 50, Pav Bhaji 80, Vada Pav 25, Ragda Pattice 50', Sweets: 'Gulab Jamun (2) 40, Rasgulla (2) 40, Jalebi 40, Rasmalai 60, Kaju Katli (250 g) 250, Mysore Pak (250 g) 160',
    Snacks: 'Samosa 15, Kachori 20, Mirchi Bajji 30', 'Cold drinks': DRINKS } },
];

export const MENU_TEMPLATES = TEMPLATES.map(({ id, name, hint, menu }) => ({
  id, name, hint,
  categories: Object.entries(menu).map(([cat, list]): DraftCategory => ({
    name: cat,
    items: list.split(', ').map((x) => {
      const i = x.lastIndexOf(' ');
      const n = x.slice(0, i);
      return { name: n, price: Number(x.slice(i + 1)) * 100, isVeg: guessVeg(n, cat), sendToKitchen: guessKitchen(n) && n !== 'Cool Drink' };
    }),
  })),
}));
