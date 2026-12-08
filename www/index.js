// www.zapp.ing → zapp.ing, permanently, keeping the path and query.
// One hostname means one set of pages and one favicon for search engines.
export default {
  fetch(request) {
    const url = new URL(request.url);
    url.protocol = "https:";
    url.hostname = "zapp.ing";
    url.port = "";
    return Response.redirect(url.toString(), 301);
  },
};
