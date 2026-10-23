import { checkHadrianNetwork } from "../../../lib/rome";



export async function GET() {
  try {
    const network = await checkHadrianNetwork();

    return Response.json(network);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Unable to connect to Hadrian";

    return Response.json(
      {
        connected: false,
        name: "Rome Hadrian",
        error: message,
      },
      { status: 502 }
    );
  }
}