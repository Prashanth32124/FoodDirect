export const FALLBACK_FOOD_IMAGE = "/images/food/andhra-meals.jpg";

export interface CravingItem {
  id: string;
  label: string;
  image: string;
  keywords: string[];
}

export const CRAVINGS: CravingItem[] = [
  {
    id: "biryani",
    label: "Biryani",
    image: "/images/food/chicken-biryani.jpg",
    keywords: ["biryani", "dum", "pulao"],
  },
  {
    id: "dosa",
    label: "Dosa",
    image: "/images/food/masala-dosa.jpg",
    keywords: ["dosa", "idli", "tiffin", "pesarattu", "vada", "poori", "pongal"],
  },
  {
    id: "meals",
    label: "Meals",
    image: "/images/food/andhra-meals.jpg",
    keywords: ["meal", "thali", "pappu", "curd rice", "pulihora", "curry"],
  },
  {
    id: "starters",
    label: "Starters",
    image: "/images/food/chicken-65.jpg",
    keywords: ["starter", "65", "chilli", "fry", "vada"],
  },
  {
    id: "burgers",
    label: "Burgers",
    image: "/images/food/burger.jpg",
    keywords: ["burger", "sandwich"],
  },
  {
    id: "pizza",
    label: "Pizza",
    image: "/images/food/pizza.jpg",
    keywords: ["pizza", "pasta"],
  },
  {
    id: "beverages",
    label: "Beverages",
    image: "/images/food/filter-coffee.jpg",
    keywords: ["coffee", "tea", "beverage", "majjiga", "buttermilk", "juice", "drink"],
  },
  {
    id: "desserts",
    label: "Desserts",
    image: "/images/food/double-ka-meetha.jpg",
    keywords: ["dessert", "sweet", "meetha", "gulab", "halwa", "payasam"],
  },
];

export interface RestaurantVisualMeta {
  coverImage: string;
  rating: string | null;
  ratingCount: string | null;
  cuisines: string;
  overlayHeadline: string;
}

const RESTAURANT_COVER_BY_ID: Record<
  string,
  { coverImage: string; cuisines: string; overlayHeadline: string }
> = {
  "a1111111-1111-4111-8111-111111111101": {
    coverImage: "/images/food/rest-tiffin.jpg",
    cuisines: "South Indian, Tiffins, Filter Coffee",
    overlayHeadline: "0% MARKUP • MENU PRICE",
  },
  "a1111111-1111-4111-8111-111111111102": {
    coverImage: "/images/food/rest-andhra-meals.jpg",
    cuisines: "Andhra Meals, Home Style, Curries",
    overlayHeadline: "0% MARKUP • MENU PRICE",
  },
  "a1111111-1111-4111-8111-111111111103": {
    coverImage: "/images/food/rest-biryani.jpg",
    cuisines: "Biryani, Andhra Starters, Curries",
    overlayHeadline: "0% MARKUP • MENU PRICE",
  },
};

function formatRatingCount(count: number): string {
  if (count >= 1000) {
    return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}K+`;
  }
  return String(count);
}

export function getRestaurantVisualMeta(rest: {
  id: string;
  name: string;
  categories?: string[];
  avg_rating?: number | null;
  rating_count?: number | null;
}): RestaurantVisualMeta {
  const hasRealRating =
    typeof rest.avg_rating === "number" &&
    Number.isFinite(rest.avg_rating) &&
    rest.avg_rating > 0 &&
    typeof rest.rating_count === "number" &&
    Number.isFinite(rest.rating_count) &&
    rest.rating_count > 0;

  const rating = hasRealRating ? rest.avg_rating!.toFixed(1) : null;
  const ratingCount = hasRealRating
    ? formatRatingCount(Math.round(rest.rating_count!))
    : null;

  const known = RESTAURANT_COVER_BY_ID[rest.id];
  if (known) {
    return {
      ...known,
      rating,
      ratingCount,
    };
  }

  const haystack = `${rest.name} ${(rest.categories ?? []).join(" ")}`.toLowerCase();

  let coverImage = "/images/food/rest-andhra-meals.jpg";
  let cuisines = (rest.categories ?? []).slice(0, 3).join(", ") || "Indian, Local Kitchen";

  if (haystack.includes("biryani") || haystack.includes("spice") || haystack.includes("kebab")) {
    coverImage = "/images/food/rest-biryani.jpg";
    if (!rest.categories?.length) cuisines = "Biryani, Starters, Curries";
  } else if (
    haystack.includes("tiffin") ||
    haystack.includes("dosa") ||
    haystack.includes("idli") ||
    haystack.includes("breakfast")
  ) {
    coverImage = "/images/food/rest-tiffin.jpg";
    if (!rest.categories?.length) cuisines = "South Indian, Tiffins, Coffee";
  } else if (haystack.includes("pizza")) {
    coverImage = "/images/food/pizza.jpg";
    if (!rest.categories?.length) cuisines = "Pizza, Fast Food";
  } else if (haystack.includes("burger")) {
    coverImage = "/images/food/burger.jpg";
    if (!rest.categories?.length) cuisines = "Burgers, Snacks";
  }

  return {
    coverImage,
    rating,
    ratingCount,
    cuisines,
    overlayHeadline: "0% MARKUP • MENU PRICE",
  };
}

export interface DishVisualMeta {
  image: string;
  description: string;
  isBestseller: boolean;
}

const DISH_META_EXACT: Record<string, DishVisualMeta> = {
  "steamed idli (2 pcs)": {
    image: "/images/food/idli.jpg",
    description: "Soft, fluffy fermented rice cakes served hot with coconut chutney and homestyle sambar.",
    isBestseller: true,
  },
  "plain dosa": {
    image: "/images/food/masala-dosa.jpg",
    description: "Thin, crisp golden rice-and-lentil crepe roasted lightly with fresh chutneys and sambar.",
    isBestseller: false,
  },
  "masala dosa": {
    image: "/images/food/masala-dosa.jpg",
    description: "Crisp golden dosa folded around mildly spiced potato masala, served with chutney and sambar.",
    isBestseller: true,
  },
  "pesarattu upma": {
    image: "/images/food/masala-dosa.jpg",
    description: "Andhra green moong dal crepe stuffed with ginger-spiced semolina upma and allam chutney.",
    isBestseller: false,
  },
  "ghee pongal": {
    image: "/images/food/pongal.jpg",
    description: "Warm comfort rice and moong dal simmered in pure ghee with black pepper, cumin, and cashews.",
    isBestseller: false,
  },
  "medu vada (2 pcs)": {
    image: "/images/food/vada.jpg",
    description: "Golden crisp savory urad dal fritters seasoned with curry leaves, served with sambar.",
    isBestseller: false,
  },
  "poori bhaji": {
    image: "/images/food/poori-bhaji.jpg",
    description: "Two fluffy puffed whole-wheat pooris paired with spiced yellow potato onion masala.",
    isBestseller: false,
  },
  "filter coffee": {
    image: "/images/food/filter-coffee.jpg",
    description: "Strong South Indian chicory-blend decoction frothed with farm-fresh hot milk.",
    isBestseller: true,
  },
  "full andhra veg meals": {
    image: "/images/food/andhra-meals.jpg",
    description: "Traditional banana-leaf thali with rice, dal pappu, sambar, fry, veg curry, curd, and pickle.",
    isBestseller: true,
  },
  "curd rice": {
    image: "/images/food/curd-rice.jpg",
    description: "Chilled creamy curd rice tempered with mustard seeds, curry leaves, green chilli, and pomegranate.",
    isBestseller: false,
  },
  "mudda pappu & avakaya": {
    image: "/images/food/andhra-meals.jpg",
    description: "Classic steamed white rice topped with comfort toor dal, pure ghee, and spicy Andhra mango pickle.",
    isBestseller: false,
  },
  "royyala curry (prawns)": {
    image: "/images/food/prawns-curry.jpg",
    description: "Coastal Andhra style juicy prawns slow-cooked in a fiery onion-tomato and roasted spice masala.",
    isBestseller: true,
  },
  "gutti vankaya curry": {
    image: "/images/food/veg-curry.jpg",
    description: "Tender baby brinjals stuffed with roasted peanut, sesame, coconut, and tamarind spice blend.",
    isBestseller: false,
  },
  "veg curry parcel (2 curries)": {
    image: "/images/food/veg-curry.jpg",
    description: "Homestyle pack of two freshly cooked seasonal Andhra vegetarian curries for lunch or dinner.",
    isBestseller: false,
  },
  "tamarind pulihora": {
    image: "/images/food/andhra-meals.jpg",
    description: "Tangy temple-style tamarind rice tossed with roasted peanuts, chana dal, and fragrant curry leaves.",
    isBestseller: false,
  },
  "spiced majjiga (buttermilk)": {
    image: "/images/food/filter-coffee.jpg",
    description: "Refreshing chilled churned buttermilk lightly spiced with crushed ginger, coriander, and green chilli.",
    isBestseller: false,
  },
  "chicken dum biryani": {
    image: "/images/food/chicken-biryani.jpg",
    description: "Long-grain saffron basmati rice layered with marinated chicken, mint, and crisp fried onions.",
    isBestseller: true,
  },
  "fry piece chicken biryani": {
    image: "/images/food/chicken-biryani.jpg",
    description: "Fragrant Vijayawada-style dum rice topped with crispy spiced pepper-tossed chicken fry pieces.",
    isBestseller: true,
  },
  "paneer dum biryani": {
    image: "/images/food/paneer-biryani.jpg",
    description: "Aromatic basmati rice sealed with charred spiced paneer cubes, caramelised onions, and raita.",
    isBestseller: false,
  },
  "mutton dum biryani": {
    image: "/images/food/chicken-biryani.jpg",
    description: "Slow-cooked tender bone-in mutton sealed on dum with aged basmati rice and warm whole spices.",
    isBestseller: false,
  },
  "chicken 65": {
    image: "/images/food/chicken-65.jpg",
    description: "Crispy bite-sized spiced chicken tossed in fiery red masala, crunchy curry leaves, and chillies.",
    isBestseller: true,
  },
  "chilli chicken": {
    image: "/images/food/chicken-65.jpg",
    description: "Wok-tossed boneless chicken finished in tangy garlic-chilli sauce with crisp peppers and spring onion.",
    isBestseller: false,
  },
  "gongura chicken curry": {
    image: "/images/food/prawns-curry.jpg",
    description: "Tangy Andhra sorrel-leaf chicken curry simmered with crushed garlic, coriander, and Guntur chillies.",
    isBestseller: false,
  },
  "double ka meetha": {
    image: "/images/food/double-ka-meetha.jpg",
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
  const hasCustomUrl =
    Boolean(customUrl) &&
    (customUrl!.startsWith("https://") || customUrl!.startsWith("/"));

  const key = item.name.trim().toLowerCase();
  const exact = DISH_META_EXACT[key];
  if (exact) {
    return {
      ...exact,
      image: hasCustomUrl ? customUrl! : exact.image,
    };
  }

  const haystack = `${item.name} ${item.category}`.toLowerCase();
  let image = item.is_veg ? "/images/food/veg-curry.jpg" : "/images/food/chicken-65.jpg";

  if (haystack.includes("biryani") || haystack.includes("pulao")) {
    image = item.is_veg ? "/images/food/paneer-biryani.jpg" : "/images/food/chicken-biryani.jpg";
  } else if (haystack.includes("dosa") || haystack.includes("pesarattu")) {
    image = "/images/food/masala-dosa.jpg";
  } else if (haystack.includes("idli")) {
    image = "/images/food/idli.jpg";
  } else if (haystack.includes("vada")) {
    image = "/images/food/vada.jpg";
  } else if (haystack.includes("pongal")) {
    image = "/images/food/pongal.jpg";
  } else if (haystack.includes("poori")) {
    image = "/images/food/poori-bhaji.jpg";
  } else if (haystack.includes("curd rice")) {
    image = "/images/food/curd-rice.jpg";
  } else if (haystack.includes("meal") || haystack.includes("thali") || haystack.includes("rice")) {
    image = "/images/food/andhra-meals.jpg";
  } else if (haystack.includes("prawn") || haystack.includes("royyala") || haystack.includes("fish")) {
    image = "/images/food/prawns-curry.jpg";
  } else if (haystack.includes("coffee") || haystack.includes("tea") || haystack.includes("drink") || haystack.includes("beverage")) {
    image = "/images/food/filter-coffee.jpg";
  } else if (haystack.includes("sweet") || haystack.includes("dessert") || haystack.includes("meetha")) {
    image = "/images/food/double-ka-meetha.jpg";
  } else if (haystack.includes("burger")) {
    image = "/images/food/burger.jpg";
  } else if (haystack.includes("pizza")) {
    image = "/images/food/pizza.jpg";
  }

  return {
    image: hasCustomUrl ? customUrl! : image,
    description: `Freshly prepared ${item.name.toLowerCase()} served hot at the exact restaurant menu price.`,
    isBestseller: false,
  };
}
