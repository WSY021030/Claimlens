
import ELK from "elkjs/lib/elk.bundled.js";

const elk = new ELK();

const DEFAULT_WIDTH = 184;
const DEFAULT_HEIGHT = 122;

function getNodeSize(node) {
  return {
    width: node.data.semanticType === "claim"
      ? 190
      : DEFAULT_WIDTH,
    height: node.data.semanticType === "claim"
      ? 104
      : DEFAULT_HEIGHT,
  };
}

function radialLayout(nodes, edges) {
  const claims = nodes.filter(
    (node) => node.data.semanticType === "claim"
  );

  const evidence = nodes.filter(
    (node) => node.data.semanticType !== "claim"
  );

  // This arrangement is designed for one central claim.
  // Fall back to layered layout for other graph structures.
  if (claims.length !== 1 || evidence.length === 0) {
    return null;
  }

  const claim = claims[0];
  const claimSize = getNodeSize(claim);

  const centerX = 500;
  const centerY = 400;

  // Radius scales slightly with evidence count.
  const radiusX = Math.max(340, evidence.length * 58);
  const radiusY = Math.max(270, evidence.length * 43);

  const positions = new Map();

  positions.set(claim.id, {
    x: centerX - claimSize.width / 2,
    y: centerY - claimSize.height / 2,
  });

  evidence.forEach((node, index) => {
    const size = getNodeSize(node);

    // Start at the top and distribute evenly.
    const angle =
      -Math.PI / 2 +
      (2 * Math.PI * index) / evidence.length;

    positions.set(node.id, {
      x: centerX +
        radiusX * Math.cos(angle) -
        size.width / 2,
      y: centerY +
        radiusY * Math.sin(angle) -
        size.height / 2,
    });
  });

  return nodes.map((node) => ({
    ...node,
    position: positions.get(node.id),
  }));
}

export async function layoutGraph(
  nodes,
  edges,
  direction = "RADIAL"
) {
  if (direction === "RADIAL") {
    const radial = radialLayout(nodes, edges);

    if (radial) return radial;

    direction = "DOWN";
  }

  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.spacing.nodeNode": "42",
      "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding":
        "[top=30,left=30,bottom=30,right=30]",
    },
    children: nodes.map((node) => {
      const size = getNodeSize(node);

      return {
        id: node.id,
        ...size,
      };
    }),
    edges: edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  };

  const result = await elk.layout(graph);

  const byId = new Map(
    result.children.map((child) => [child.id, child])
  );

  return nodes.map((node) => {
    const positioned = byId.get(node.id);

    return {
      ...node,
      position: {
        x: positioned?.x ?? 0,
        y: positioned?.y ?? 0,
      },
    };
  });
}
