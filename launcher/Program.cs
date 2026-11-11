using System.Diagnostics;
using System.Windows.Forms;

namespace ApexNightsLauncher;

internal static class Program
{
    // The live portal owns accounts and game saves. Launching this address keeps
    // every player's sign-in on the real service instead of creating local data.
    private const string GameUrl = "https://apex-nights-t5mf9ingg79.qoder.website/";

    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();

        try
        {
            var edge = FindEdge();
            if (edge is not null)
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = edge,
                    Arguments = $"--app=\"{GameUrl}\" --start-maximized",
                    UseShellExecute = true,
                });
                return;
            }

            // Every supported Windows installation has a default web browser.
            // This fallback preserves the same hosted sign-in experience.
            Process.Start(new ProcessStartInfo
            {
                FileName = GameUrl,
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                "APEX NIGHTS could not open your web browser.\n\n" + ex.Message,
                "APEX NIGHTS",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }

    private static string? FindEdge()
    {
        var candidates = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
        };

        return candidates.FirstOrDefault(File.Exists);
    }
}
