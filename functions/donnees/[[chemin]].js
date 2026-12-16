// Les articles de chaque compte passent uniquement par /api/articles, qui vérifie qui est connecté.
export const onRequest = () => new Response("Introuvable", { status: 404 });
