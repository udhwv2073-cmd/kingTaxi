[out:json][timeout:180];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"]["area"!="yes"](52.506424,13.374832,52.531576,13.416168);
  way["highway"="service"]["name"](52.506424,13.374832,52.531576,13.416168);
  way["building"](52.506424,13.374832,52.531576,13.416168);
  node["highway"="traffic_signals"](52.506424,13.374832,52.531576,13.416168);
  nwr["amenity"="fuel"](52.506424,13.374832,52.531576,13.416168);
  nwr["name"]["tourism"~"^(museum|attraction|hotel|gallery|viewpoint)$"](52.506424,13.374832,52.531576,13.416168);
  nwr["name"]["amenity"~"^(theatre|university|townhall|library|hospital|cinema|place_of_worship|marketplace)$"](52.506424,13.374832,52.531576,13.416168);
  nwr["name"]["railway"="station"](52.506424,13.374832,52.531576,13.416168);
  nwr["name"]["shop"~"^(mall|department_store)$"](52.506424,13.374832,52.531576,13.416168);
  nwr["name"]["historic"~"^(monument|memorial|castle)$"](52.506424,13.374832,52.531576,13.416168);
  way["leisure"="park"](52.506424,13.374832,52.531576,13.416168);
  way["natural"="water"](52.506424,13.374832,52.531576,13.416168);
  relation["natural"="water"](52.506424,13.374832,52.531576,13.416168);
  way["waterway"="river"](52.506424,13.374832,52.531576,13.416168);
);
out body geom;
