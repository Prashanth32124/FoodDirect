import type { ImageSourcePropType } from "react-native";

const FOOD_IMAGES = {
  "andhra-meals": require("../../assets/images/food/andhra-meals.jpg"),
  burger: require("../../assets/images/food/burger.jpg"),
  "chicken-65": require("../../assets/images/food/chicken-65.jpg"),
  "chicken-biryani": require("../../assets/images/food/chicken-biryani.jpg"),
  "curd-rice": require("../../assets/images/food/curd-rice.jpg"),
  "double-ka-meetha": require("../../assets/images/food/double-ka-meetha.jpg"),
  "filter-coffee": require("../../assets/images/food/filter-coffee.jpg"),
  idli: require("../../assets/images/food/idli.jpg"),
  "masala-dosa": require("../../assets/images/food/masala-dosa.jpg"),
  "paneer-biryani": require("../../assets/images/food/paneer-biryani.jpg"),
  pizza: require("../../assets/images/food/pizza.jpg"),
  pongal: require("../../assets/images/food/pongal.jpg"),
  "poori-bhaji": require("../../assets/images/food/poori-bhaji.jpg"),
  "prawns-curry": require("../../assets/images/food/prawns-curry.jpg"),
  "rest-andhra-meals": require("../../assets/images/food/rest-andhra-meals.jpg"),
  "rest-biryani": require("../../assets/images/food/rest-biryani.jpg"),
  "rest-tiffin": require("../../assets/images/food/rest-tiffin.jpg"),
  vada: require("../../assets/images/food/vada.jpg"),
  "veg-curry": require("../../assets/images/food/veg-curry.jpg"),
} as const;

export const FALLBACK_FOOD_IMAGE: ImageSourcePropType = FOOD_IMAGES["andhra-meals"];

export interface CravingItem {
  id: string;
  label: string;
  image: ImageSourcePropType;
  keywords: string[];
}

export const CRAVINGS: CravingItem[] = [
  {
    id: "biryani",
    label: "Biryani",
    image: FOOD_IMAGES["chicken-biryani"],
    keywords: ["biryani", "dum", "pulao"],
  },
  {
    id: "dosa",
    label: "Dosa",
    image: FOOD_IMAGES["masala-dosa"],
    keywords: ["dosa", "idli", "tiffin", "pesarattu", "vada", "poori", "pongal"],
  },
  {
    id: "meals",
    label: "Meals",
    image: FOOD_IMAGES["andhra-meals"],
    keywords: ["meal", "thali", "pappu", "curd rice", "pulihora", "curry"],
  },
  {
    id: "starters",
    label: "Starters",
    image: FOOD_IMAGES["chicken-65"],
    keywords: ["starter", "65", "chilli", "fry", "vada"],
  },
  {
    id: "burgers",
    label: "Burgers",
    image: FOOD_IMAGES.burger,
    keywords: ["burger", "sandwich"],
  },
  {
    id: "pizza",
    label: "Pizza",
    image: FOOD_IMAGES.pizza,
    keywords: ["pizza", "pasta"],
  },
  {
    id: "beverages",
    label: "Beverages",
    image: FOOD_IMAGES["filter-coffee"],
    keywords: ["coffee", "tea", "beverage", "majjiga", "buttermilk", "juice", "drink"],
  },
  {
    id: "desserts",
    label: "Desserts",
    image: FOOD_IMAGES["double-ka-meetha"],
    keywords: ["dessert", "sweet", "meetha", "gulab", "halwa", "payasam"],
  },
];

export interface RestaurantVisualMeta {
  coverImage: ImageSourcePropType;
  rating: string;
  ratingCount: string;
  cuisines: string;
  overlayHeadline: string;
}

const RESTAURANT_META_BY_ID: Record<string, RestaurantVisualMeta> = {
  "a1111111-1111-4111-8111-111111111101": {
    coverImage: FOOD_IMAGES["rest-tiffin"],
    rating: "4.6",
    ratingCount: "1.2K+",
    cuisines: "South Indian, Tiffins, Filter Coffee",
    overlayHeadline: "0% MARKUP • MENU PRICE",
  },
  "a1111111-1111-4111-8111-111111111102": {
    coverImage: FOOD_IMAGES["rest-andhra-meals"],
    rating: "4.5",
    ratingCount: "850+",
    cuisines: "Andhra Meals, Home Style, Curries",
    overlayHeadline: "0% MARKUP • MENU PRICE",
  },
  "a1111111-1111-4111-8111-111111111103": {
    coverImage: FOOD_IMAGES["rest-biryani"],
    rating: "4.4",
    ratingCount: "1.5K+",
    cuisines: "Biryani, Andhra Starters, Curries",
    overlayHeadline: "0% MARKUP • MENU PRICE",
  },
};

export function getRestaurantVisualMeta(rest: {
  id: string;
  name: string;
  categories?: string[];
}): RestaurantVisualMeta {
  const known = RESTAURANT_META_BY_ID[rest.id];
  if (known) return known;

  const haystack = `${rest.name} ${(rest.categories ?? []).join(" ")}`.toLowerCase();

  let coverImage: ImageSourcePropType = FOOD_IMAGES["rest-andhra-meals"];
  let cuisines = (rest.categories ?? []).slice(0, 3).join(", ") || "Indian, Local Kitchen";

  if (haystack.includes("biryani") || haystack.includes("spice") || haystack.includes("kebab")) {
    coverImage = FOOD_IMAGES["rest-biryani"];
    if (!rest.categories?.length) cuisines = "Biryani, Starters, Curries";
  } else if (
    haystack.includes("tiffin") ||
    haystack.includes("dosa") ||
    haystack.includes("idli") ||
    haystack.includes("breakfast")
  ) {
    coverImage = FOOD_IMAGES["rest-tiffin"];
    if (!rest.categories?.length) cuisines = "South Indian, Tiffins, Coffee";
  } else if (haystack.includes("pizza")) {
    coverImage = FOOD_IMAGES.pizza;
    if (!rest.categories?.length) cuisines = "Pizza, Fast Food";
  } else if (haystack.includes("burger")) {
    coverImage = FOOD_IMAGES.burger;
    if (!rest.categories?.length) cuisines = "Burgers, Snacks";
  }

  return {
    coverImage,
    rating: "4.3",
    ratingCount: "250+",
    cuisines,
    overlayHeadline: "0% MARKUP • MENU PRICE",
  };
}

export interface DishVisualMeta {
  source: ImageSourcePropType;
  description: string;
  isBestseller: boolean;
}

const DISH_META_EXACT: Record<string, DishVisualMeta> = {
  "steamed idli (2 pcs)": {
    source: FOOD_IMAGES.idli,
    description: "Soft, fluffy fermented rice cakes served hot with coconut chutney and homestyle sambar.",
    isBestseller: true,
  },
  "plain dosa": {
    source: FOOD_IMAGES["masala-dosa"],
    description: "Thin, crisp golden rice-and-lentil crepe roasted lightly with fresh chutneys and sambar.",
    isBestseller: false,
  },
  "masala dosa": {
    source: FOOD_IMAGES["masala-dosa"],
    description: "Crisp golden dosa folded around mildly spiced potato masala, served with chutney and sambar.",
    isBestseller: true,
  },
  "pesarattu upma": {
    source: FOOD_IMAGES["masala-dosa"],
    description: "Andhra green moong dal crepe stuffed with ginger-spiced semolina upma and allam chutney.",
    isBestseller: false,
  },
  "ghee pongal": {
    source: FOOD_IMAGES.pongal,
    description: "Warm comfort rice and moong dal simmered in pure ghee with black pepper, cumin, and cashews.",
    isBestseller: false,
  },
  "medu vada (2 pcs)": {
    source: FOOD_IMAGES.vada,
    description: "Golden crisp savory urad dal fritters seasoned with curry leaves, served with sambar.",
    isBestseller: false,
  },
  "poori bhaji": {
    source: FOOD_IMAGES["poori-bhaji"],
    description: "Two fluffy puffed whole-wheat pooris paired with spiced yellow potato onion masala.",
    isBestseller: false,
  },
  "filter coffee": {
    source: FOOD_IMAGES["filter-coffee"],
    description: "Strong South Indian chicory-blend decoction frothed with farm-fresh hot milk.",
    isBestseller: true,
  },
  "full andhra veg meals": {
    source: FOOD_IMAGES["andhra-meals"],
    description: "Traditional banana-leaf thali with rice, dal pappu, sambar, fry, veg curry, curd, and pickle.",
    isBestseller: true,
  },
  "curd rice": {
    source: FOOD_IMAGES["curd-rice"],
    description: "Chilled creamy curd rice tempered with mustard seeds, curry leaves, green chilli, and pomegranate.",
    isBestseller: false,
  },
  "mudda pappu & avakaya": {
    source: FOOD_IMAGES["andhra-meals"],
    description: "Classic steamed white rice topped with comfort toor dal, pure ghee, and spicy Andhra mango pickle.",
    isBestseller: false,
  },
  "royyala curry (prawns)": {
    source: FOOD_IMAGES["prawns-curry"],
    description: "Coastal Andhra style juicy prawns slow-cooked in a fiery onion-tomato and roasted spice masala.",
    isBestseller: true,
  },
  "gutti vankaya curry": {
    source: FOOD_IMAGES["veg-curry"],
    description: "Tender baby brinjals stuffed with roasted peanut, sesame, coconut, and tamarind spice blend.",
    isBestseller: false,
  },
  "veg curry parcel (2 curries)": {
    source: FOOD_IMAGES["veg-curry"],
    description: "Homestyle pack of two freshly cooked seasonal Andhra vegetarian curries for lunch or dinner.",
    isBestseller: false,
  },
  "tamarind pulihora": {
    source: FOOD_IMAGES["andhra-meals"],
    description: "Tangy temple-style tamarind rice tossed with roasted peanuts, chana dal, and fragrant curry leaves.",
    isBestseller: false,
  },
  "spiced majjiga (buttermilk)": {
    source: FOOD_IMAGES["filter-coffee"],
    description: "Refreshing chilled churned buttermilk lightly spiced with crushed ginger, coriander, and green chilli.",
    isBestseller: false,
  },
  "chicken dum biryani": {
    source: FOOD_IMAGES["chicken-biryani"],
    description: "Long-grain saffron basmati rice layered with marinated chicken, mint, and crisp fried onions.",
    isBestseller: true,
  },
  "fry piece chicken biryani": {
    source: FOOD_IMAGES["chicken-biryani"],
    description: "Fragrant Vijayawada-style dum rice topped with crispy spiced pepper-tossed chicken fry pieces.",
    isBestseller: true,
  },
  "paneer dum biryani": {
    source: FOOD_IMAGES["paneer-biryani"],
    description: "Aromatic basmati rice sealed with charred spiced paneer cubes, caramelised onions, and raita.",
    isBestseller: false,
  },
  "mutton dum biryani": {
    source: FOOD_IMAGES["chicken-biryani"],
    description: "Slow-cooked tender bone-in mutton sealed on dum with aged basmati rice and warm whole spices.",
    isBestseller: false,
  },
  "chicken 65": {
    source: FOOD_IMAGES["chicken-65"],
    description: "Crispy bite-sized spiced chicken tossed in fiery red masala, crunchy curry leaves, and chillies.",
    isBestseller: true,
  },
  "chilli chicken": {
    source: FOOD_IMAGES["chicken-65"],
    description: "Wok-tossed boneless chicken finished in tangy garlic-chilli sauce with crisp peppers and spring onion.",
    isBestseller: false,
  },
  "gongura chicken curry": {
    source: FOOD_IMAGES["prawns-curry"],
    description: "Tangy Andhra sorrel-leaf chicken curry simmered with crushed garlic, coriander, and Guntur chillies.",
    isBestseller: false,
  },
  "double ka meetha": {
    source: FOOD_IMAGES["double-ka-meetha"],
    description: "Warm golden bread pudding soaked in saffron cardamom rabri, garnished with pistachios and almonds.",
    isBestseller: false,
  },
};

export function getDishVisualMeta(item: {
  name: string;
  category: string;
  is_veg: boolean;
  menu_proof_photo_url?: string | null;
}): DishVisualMeta {
  const customUrl = item.menu_proof_photo_url?.trim();
  const hasHttpsUrl = Boolean(customUrl && customUrl.startsWith("https://"));

  const key = item.name.trim().toLowerCase();
  const exact = DISH_META_EXACT[key];
  if (exact) {
    return {
      ...exact,
      source: hasHttpsUrl ? { uri: customUrl! } : exact.source,
    };
  }

  const haystack = `${item.name} ${item.category}`.toLowerCase();
  let source: ImageSourcePropType = item.is_veg
    ? FOOD_IMAGES["veg-curry"]
    : FOOD_IMAGES["chicken-65"];

  if (haystack.includes("biryani") || haystack.includes("pulao")) {
    source = item.is_veg
      ? FOOD_IMAGES["paneer-biryani"]
      : FOOD_IMAGES["chicken-biryani"];
  } else if (haystack.includes("dosa") || haystack.includes("pesarattu")) {
    source = FOOD_IMAGES["masala-dosa"];
  } else if (haystack.includes("idli")) {
    source = FOOD_IMAGES.idli;
  } else if (haystack.includes("vada")) {
    source = FOOD_IMAGES.vada;
  } else if (haystack.includes("pongal")) {
    source = FOOD_IMAGES.pongal;
  } else if (haystack.includes("poori")) {
    source = FOOD_IMAGES["poori-bhaji"];
  } else if (haystack.includes("curd rice")) {
    source = FOOD_IMAGES["curd-rice"];
  } else if (
    haystack.includes("meal") ||
    haystack.includes("thali") ||
    haystack.includes("rice")
  ) {
    source = FOOD_IMAGES["andhra-meals"];
  } else if (
    haystack.includes("prawn") ||
    haystack.includes("royyala") ||
    haystack.includes("fish")
  ) {
    source = FOOD_IMAGES["prawns-curry"];
  } else if (
    haystack.includes("coffee") ||
    haystack.includes("tea") ||
    haystack.includes("drink") ||
    haystack.includes("beverage")
  ) {
    source = FOOD_IMAGES["filter-coffee"];
  } else if (
    haystack.includes("sweet") ||
    haystack.includes("dessert") ||
    haystack.includes("meetha")
  ) {
    source = FOOD_IMAGES["double-ka-meetha"];
  } else if (haystack.includes("burger")) {
    source = FOOD_IMAGES.burger;
  } else if (haystack.includes("pizza")) {
    source = FOOD_IMAGES.pizza;
  }

  return {
    source: hasHttpsUrl ? { uri: customUrl! } : source,
    description: `Freshly prepared ${item.name.toLowerCase()} served hot at the exact restaurant menu price.`,
    isBestseller: false,
  };
}
