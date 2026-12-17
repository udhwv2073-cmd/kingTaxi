[out:json][timeout:180];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"]["area"!="yes"](50.972314,11.315586,50.986686,11.338414);
  way["highway"="service"]["name"](50.972314,11.315586,50.986686,11.338414);
  way["building"](50.972314,11.315586,50.986686,11.338414);
  node["highway"="traffic_signals"](50.972314,11.315586,50.986686,11.338414);
  nwr["amenity"="fuel"](50.972314,11.315586,50.986686,11.338414);
  nwr["name"]["tourism"~"^(museum|attraction|hotel|gallery|viewpoint)$"](50.972314,11.315586,50.986686,11.338414);
  nwr["name"]["amenity"~"^(theatre|university|townhall|library|hospital|cinema|place_of_worship|marketplace)$"](50.972314,11.315586,50.986686,11.338414);
  nwr["name"]["railway"="station"](50.972314,11.315586,50.986686,11.338414);
  nwr["name"]["shop"~"^(mall|department_store)$"](50.972314,11.315586,50.986686,11.338414);
  nwr["name"]["historic"~"^(monument|memorial|castle)$"](50.972314,11.315586,50.986686,11.338414);
  way["leisure"="park"](50.972314,11.315586,50.986686,11.338414);
  way["natural"="water"](50.972314,11.315586,50.986686,11.338414);
  relation["natural"="water"](50.972314,11.315586,50.986686,11.338414);
  way["waterway"="river"](50.972314,11.315586,50.986686,11.338414);
);
out body geom;
