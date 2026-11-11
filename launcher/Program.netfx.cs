using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class ApexNights
{
    private const string GameUrl = "https://apex-nights-t5mf9ingg79.qoder.website/";

    [STAThread]
    private static void Main()
    {
        try
        {
            var edge = FindEdge();
            if (edge != null)
            {
                Process.Start(edge, "--app=\"" + GameUrl + "\" --start-maximized");
            }
            else
            {
                Process.Start(GameUrl);
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "APEX NIGHTS could not open your web browser.\r\n\r\n" + error.Message,
                "APEX NIGHTS",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }

    private static string FindEdge()
    {
        var paths = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
        };

        foreach (var path in paths)
        {
            if (File.Exists(path)) return path;
        }
        return null;
    }
}
